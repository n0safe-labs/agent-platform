import { Injectable } from '@nestjs/common';
import type Docker from 'dockerode';
import { createDockerClient, INSTANCE_LABEL, instanceId } from './docker-client';
import { execInContainer } from './docker-exec';
import { imageSourceSha, isMissingImageLookup } from './image';
import type {
    ImageInspection,
    WorkerExecOptions,
    WorkerExecResult,
    WorkerHandle,
    WorkerInspection,
    WorkerRuntime,
    WorkerSpec,
} from './worker-runtime.interface';

const MANAGED_LABEL = 'agent-platform.managed';
const JOB_LABEL = 'agent-platform.job_id';
const START_TIMEOUT_MS = 90_000;

/**
 * Docker Swarm worker runtime: each worker is a short-lived, single-replica
 * service with no restart policy, so deleting the service deterministically
 * removes the task and its container.
 *
 * Same security baseline as the Docker runtime (non-root image user, all
 * capabilities dropped, no-new-privileges, CPU/memory/PID limits, tmpfs scratch,
 * no host mounts, no published ports, private overlay network).
 *
 * LIMITATION (documented, enforced): checkout seeding and result collection use
 * the engine's container API (`putArchive` / `exec`), which is node-local. Tasks
 * are therefore pinned to the node whose engine the controller talks to. Spreading
 * workers across nodes would need a node-local agent or an artifact channel.
 *
 * The controller must be attached to the (attachable overlay) worker network so
 * it can resolve `<service-name>` and reach the host on its AHP port.
 */
@Injectable()
export class SwarmWorkerRuntime implements WorkerRuntime {
    readonly name = 'swarm';
    private readonly docker: Docker;
    private nodeId?: string;

    constructor() {
        this.docker = createDockerClient();
    }

    async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
        try {
            await this.docker.ping();
            const info = await this.docker.info();
            if (info.Swarm?.LocalNodeState !== 'active') {
                return { ok: false, detail: 'docker engine is not part of a swarm (run `docker swarm init`)' };
            }
            if (!info.Swarm?.ControlAvailable) {
                return { ok: false, detail: 'this node is not a swarm manager; services cannot be managed' };
            }
            return { ok: true, detail: `swarm manager ${info.Swarm.NodeID}` };
        } catch (error) {
            return { ok: false, detail: error instanceof Error ? error.message : 'docker unavailable' };
        }
    }

    private async localNodeId(): Promise<string> {
        if (this.nodeId) return this.nodeId;
        const info = await this.docker.info();
        const nodeId = info.Swarm?.NodeID;
        if (!nodeId) throw new Error('Docker engine is not part of a swarm');
        this.nodeId = nodeId;
        return nodeId;
    }

    async createWorker(spec: WorkerSpec): Promise<WorkerHandle> {
        const nodeId = await this.localNodeId();
        const memoryBytes = spec.memoryMb ? spec.memoryMb * 1024 * 1024 : undefined;
        const service = await this.docker.createService({
            Name: spec.name,
            Labels: { [MANAGED_LABEL]: 'true', [INSTANCE_LABEL]: instanceId(), [JOB_LABEL]: spec.jobId, ...(spec.labels ?? {}) },
            TaskTemplate: {
                ContainerSpec: {
                    Image: spec.image,
                    Args: spec.command,
                    Env: Object.entries(spec.env).map(([key, value]) => `${key}=${value}`),
                    Dir: '/workspace',
                    Init: true,
                    // Never privileged, no capabilities, no privilege escalation.
                    CapabilityDrop: ['ALL'],
                    Privileges: { NoNewPrivileges: true },
                    // No host binds: scratch space is tmpfs only.
                    Mounts: [{ Type: 'tmpfs', Target: '/tmp', TmpfsOptions: { SizeBytes: 512 * 1024 * 1024 } }],
                    StopGracePeriod: 10_000_000_000,
                } as never,
                Resources: {
                    Limits: {
                        NanoCPUs: spec.cpus ? Math.round(Number.parseFloat(spec.cpus) * 1_000_000_000) : undefined,
                        MemoryBytes: memoryBytes,
                        Pids: spec.pidsLimit,
                    } as never,
                },
                // A worker is single-use: a failed task must never be rescheduled behind our back.
                RestartPolicy: { Condition: 'none' },
                Placement: { Constraints: [`node.id==${nodeId}`], MaxReplicas: 1 } as never,
                // `spec.extraHosts` (host.docker.internal:host-gateway) is not applied here: swarm services only take fixed ip addresses.
                Networks: spec.networkName ? [{ Target: spec.networkName }] : undefined,
            },
            // Created paused; `startWorker` scales it to one replica.
            Mode: { Replicated: { Replicas: 0 } },
            // DNS round-robin: no VIP, no published ports.
            EndpointSpec: { Mode: 'dnsrr' },
        } as never);
        return { workerId: service.id, containerId: service.id, name: spec.name, runtime: this.name };
    }

    async startWorker(workerId: string): Promise<void> {
        await this.scale(workerId, 1);
        const deadline = Date.now() + START_TIMEOUT_MS;
        for (;;) {
            const task = await this.currentTask(workerId);
            const state = task?.Status?.State;
            if (state === 'running') return;
            if (state && ['failed', 'rejected', 'shutdown', 'orphaned'].includes(state)) {
                throw new Error(`swarm task ${state}: ${task?.Status?.Err ?? task?.Status?.Message ?? 'unknown reason'}`);
            }
            if (Date.now() > deadline) {
                throw new Error(`swarm task did not start within ${START_TIMEOUT_MS / 1000}s (state: ${state ?? 'none'})`);
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }

    private async scale(workerId: string, replicas: number): Promise<void> {
        const service = this.docker.getService(workerId);
        const info = (await service.inspect()) as { Version: { Index: number }; Spec: Record<string, any> };
        const spec = { ...info.Spec, Mode: { Replicated: { Replicas: replicas } } };
        await service.update({ ...spec, version: info.Version.Index } as never);
    }

    private async currentTask(workerId: string) {
        const tasks = (await this.docker.listTasks({ filters: { service: [workerId] } })) as Array<{
            ID: string;
            CreatedAt: string;
            DesiredState?: string;
            Status?: { State?: string; Err?: string; Message?: string; ContainerStatus?: { ContainerID?: string } };
        }>;
        return tasks.sort((a, b) => b.CreatedAt.localeCompare(a.CreatedAt))[0];
    }

    private async containerId(workerId: string): Promise<string> {
        const task = await this.currentTask(workerId);
        const id = task?.Status?.ContainerStatus?.ContainerID;
        if (!id || task?.Status?.State !== 'running') {
            throw new Error(`swarm worker ${workerId} has no running container`);
        }
        return id;
    }

    async inspectWorker(workerId: string): Promise<WorkerInspection | null> {
        try {
            const service = (await this.docker.getService(workerId).inspect()) as {
                Spec: { Name: string; Labels?: Record<string, string> };
            };
            const task = await this.currentTask(workerId);
            const state = task?.Status?.State ?? 'pending';
            return {
                workerId,
                jobId: service.Spec.Labels?.[JOB_LABEL],
                name: service.Spec.Name,
                running: state === 'running',
                status: state,
            };
        } catch (error) {
            if ((error as { statusCode?: number }).statusCode === 404) return null;
            throw error;
        }
    }

    async stopWorker(workerId: string): Promise<void> {
        try {
            await this.scale(workerId, 0);
        } catch (error) {
            if ((error as { statusCode?: number }).statusCode !== 404) throw error;
        }
    }

    async removeWorker(workerId: string): Promise<void> {
        try {
            await this.docker.getService(workerId).remove();
        } catch (error) {
            if ((error as { statusCode?: number }).statusCode !== 404) throw error;
        }
    }

    async listManagedWorkers(): Promise<WorkerInspection[]> {
        const services = (await this.docker.listServices({
            filters: { label: [`${MANAGED_LABEL}=true`, `${INSTANCE_LABEL}=${instanceId()}`] },
        })) as Array<{ ID: string; Spec: { Name: string; Labels?: Record<string, string> } }>;
        return await Promise.all(
            services.map(async (service) => {
                const task = await this.currentTask(service.ID);
                const state = task?.Status?.State ?? 'pending';
                return {
                    workerId: service.ID,
                    jobId: service.Spec.Labels?.[JOB_LABEL],
                    name: service.Spec.Name,
                    running: state === 'running',
                    status: state,
                };
            }),
        );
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

    async putArchive(workerId: string, destinationPath: string, tar: Buffer): Promise<void> {
        await this.docker.getContainer(await this.containerId(workerId)).putArchive(tar, { path: destinationPath });
    }

    async exec(workerId: string, command: string[], options?: WorkerExecOptions): Promise<WorkerExecResult> {
        return await execInContainer(this.docker, await this.containerId(workerId), command, options);
    }
}
