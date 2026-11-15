import { Injectable } from '@nestjs/common';
import Docker from 'dockerode';
import { createDockerClient, INSTANCE_LABEL, instanceId } from './docker-client';
import { execInContainer } from './docker-exec';
import { isMissingImageLookup, imageSourceSha } from './image';
import { isMissingImage, missingImageMessage } from './missing-image';
import { WARM_LABEL, WARM_POOL_LABEL, WarmPool } from './warm-pool';
import type {
    ImageInspection,
    WarmWorkerInspection,
    WorkerExecOptions,
    WorkerExecResult,
    WorkerHandle,
    WorkerInspection,
    WorkerRuntime,
    WorkerSpec,
} from './worker-runtime.interface';

const MANAGED_LABEL = 'agent-platform.managed';
const JOB_LABEL = 'agent-platform.job_id';

/**
 * Docker Engine worker runtime.
 *
 * Security baseline applied to every worker:
 * - never privileged, never mounts the host Docker socket or host paths;
 * - all Linux capabilities dropped, `no-new-privileges`, non-root user from the image;
 * - CPU, memory and PID limits;
 * - isolated/configured network only.
 *
 * Only this trusted provisioner talks to the Docker Engine API. Agent code runs
 * inside the worker, never in the controller process.
 */
@Injectable()
export class DockerWorkerRuntime implements WorkerRuntime {
    readonly name = 'docker';
    private readonly docker: Docker;
    private readonly pool: WarmPool;

    constructor() {
        this.docker = createDockerClient();
        this.pool = new WarmPool({
            createWarmWorker: async (image, name) => {
                const container = await this.docker.createContainer(this.createOptions({ jobId: '', name, image, env: {}, labels: { [WARM_POOL_LABEL]: WARM_LABEL } }));
                return { id: container.id };
            },
            removeWorker: (id) => this.removeWorker(id),
        });
    }

    async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
        try {
            await this.docker.ping();
            return { ok: true, detail: 'docker engine reachable' };
        } catch (error) {
            return { ok: false, detail: error instanceof Error ? error.message : 'docker unavailable' };
        }
    }

    /** The create payload for a worker; the warm pool and a job use the same hardening. */
    private createOptions(spec: WorkerSpec): Docker.ContainerCreateOptions {
        return {
            name: spec.name,
            Image: spec.image,
            Cmd: spec.command,
            WorkingDir: '/workspace',
            Env: Object.entries(spec.env).map(([key, value]) => `${key}=${value}`),
            Labels: {
                [MANAGED_LABEL]: 'true',
                [INSTANCE_LABEL]: instanceId(),
                ...(spec.jobId ? { [JOB_LABEL]: spec.jobId } : {}),
                ...(spec.labels ?? {}),
            },
            HostConfig: {
                Privileged: false,
                // PID 1 reaps zombies and forwards SIGTERM so stop/cleanup is prompt.
                Init: true,
                CapDrop: ['ALL'],
                SecurityOpt: ['no-new-privileges:true'],
                Memory: spec.memoryMb ? spec.memoryMb * 1024 * 1024 : undefined,
                MemorySwap: spec.memoryMb ? spec.memoryMb * 1024 * 1024 : undefined,
                NanoCpus: spec.cpus ? Math.round(Number.parseFloat(spec.cpus) * 1_000_000_000) : undefined,
                PidsLimit: spec.pidsLimit,
                NetworkMode: spec.networkName,
                ...(spec.extraHosts?.length ? { ExtraHosts: spec.extraHosts } : {}),
                AutoRemove: false,
                // No host binds. Scratch space lives in tmpfs; the checkout goes in the image-provided /workspace.
                Tmpfs: { '/tmp': 'rw,size=512m' },
            },
        };
    }

    async createWorker(spec: WorkerSpec): Promise<WorkerHandle> {
        // Keep the pool topped up, then consume one for this image. A lease is recycled, not adopted: Docker fixes a
        // container's environment at create time and every job has its own token and prompt, so the job's container is
        // created below. A worker that ran a job never goes back into the pool.
        await this.pool.ensure();
        await this.pool.lease(spec.image);

        const container = await this.docker.createContainer(this.createOptions(spec)).catch((error: unknown) => {
            // Say what to build instead of Docker's bare "no such container - No such image".
            throw isMissingImage(error) ? new Error(missingImageMessage(spec.image)) : error;
        });

        return {
            workerId: container.id,
            containerId: container.id,
            name: spec.name,
            runtime: this.name,
        };
    }

    async inspectImage(image: string): Promise<ImageInspection> {
        try {
            const info = await this.docker.getImage(image).inspect();
            return { image, exists: true, sourceSha: imageSourceSha(info.Config?.Labels) };
        } catch (error) {
            if (isMissingImageLookup(error)) return { image, exists: false, sourceSha: null };
            throw error;
        }
    }

    async listWarmWorkers(): Promise<WarmWorkerInspection[]> {
        return this.pool.list();
    }

    async applyWarmPoolPlan(plan: { start: number; stop: readonly string[] }): Promise<void> {
        await this.pool.applyPlan(plan);
    }

    async startWorker(workerId: string): Promise<void> {
        await this.docker.getContainer(workerId).start();
    }

    async inspectWorker(workerId: string): Promise<WorkerInspection | null> {
        try {
            const info = await this.docker.getContainer(workerId).inspect();
            const labels = (info.Config?.Labels ?? {}) as Record<string, string>;
            return {
                workerId,
                jobId: labels[JOB_LABEL],
                name: info.Name?.replace(/^\//, '') ?? workerId,
                running: Boolean(info.State?.Running),
                status: info.State?.Status ?? 'unknown',
                startedAt: info.State?.StartedAt,
            };
        } catch (error) {
            if ((error as { statusCode?: number }).statusCode === 404) return null;
            throw error;
        }
    }

    async stopWorker(workerId: string, timeoutSeconds = 10): Promise<void> {
        try {
            await this.docker.getContainer(workerId).stop({ t: timeoutSeconds });
        } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            if (status !== 304 && status !== 404) throw error;
        }
    }

    async removeWorker(workerId: string): Promise<void> {
        try {
            await this.docker.getContainer(workerId).remove({ force: true, v: true });
        } catch (error) {
            if ((error as { statusCode?: number }).statusCode !== 404) throw error;
        }
    }

    async listManagedWorkers(): Promise<WorkerInspection[]> {
        const containers = await this.docker.listContainers({
            all: true,
            filters: { label: [`${MANAGED_LABEL}=true`, `${INSTANCE_LABEL}=${instanceId()}`] },
        });

        return containers.map((container) => ({
            workerId: container.Id,
            jobId: container.Labels?.[JOB_LABEL],
            name: (container.Names?.[0] ?? container.Id).replace(/^\//, ''),
            running: container.State === 'running',
            status: container.Status ?? container.State ?? 'unknown',
        }));
    }

    async putArchive(workerId: string, destinationPath: string, tar: Buffer): Promise<void> {
        await this.docker.getContainer(workerId).putArchive(tar, { path: destinationPath });
    }

    async exec(workerId: string, command: string[], options: WorkerExecOptions = {}): Promise<WorkerExecResult> {
        return await execInContainer(this.docker, workerId, command, options);
    }
}
