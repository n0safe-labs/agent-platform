import { Injectable } from '@nestjs/common';
import { WarmPool } from './warm-pool';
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

/**
 * In-memory worker runtime used for tests, local development and CI. It never
 * touches Docker, so unit and integration tests stay deterministic.
 */
@Injectable()
export class FakeWorkerRuntime implements WorkerRuntime {
    readonly name = 'fake';
    private readonly workers = new Map<string, WorkerInspection>();
    private counter = 0;
    /** Archives seeded into workers, by worker id (test inspection). */
    readonly archives = new Map<string, Array<{ path: string; tar: Buffer }>>();
    /** Images the fake engine has; an image nobody configured is present (existing tests keep working). */
    readonly images = new Map<string, ImageInspection>();
    private readonly pool = new WarmPool({
        createWarmWorker: async (_image, name) => {
            const id = `fake-warm-${++this.counter}`;
            this.workers.set(id, { workerId: id, name, running: false, status: 'created' });
            return { id };
        },
        removeWorker: async (id) => {
            this.workers.delete(id);
        },
        env: () => process.env,
    });
    /** Test hook: scripted command results. Defaults to an empty successful exec. */
    execHandler?: (workerId: string, command: string[], options?: WorkerExecOptions) => WorkerExecResult | Promise<WorkerExecResult>;

    async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
        return { ok: true, detail: 'fake runtime' };
    }

    async createWorker(spec: WorkerSpec): Promise<WorkerHandle> {
        await this.pool.ensure();
        await this.pool.lease(spec.image);
        const id = `fake-${++this.counter}`;
        this.workers.set(id, {
            workerId: id,
            jobId: spec.jobId,
            name: spec.name,
            running: false,
            status: 'created',
        });
        return { workerId: id, containerId: id, name: spec.name, runtime: this.name };
    }

    async startWorker(workerId: string): Promise<void> {
        const worker = this.workers.get(workerId);
        if (!worker) throw new Error(`Unknown fake worker ${workerId}`);
        worker.running = true;
        worker.status = 'running';
        worker.startedAt = new Date().toISOString();
    }

    async inspectWorker(workerId: string): Promise<WorkerInspection | null> {
        return this.workers.get(workerId) ?? null;
    }

    async stopWorker(workerId: string): Promise<void> {
        const worker = this.workers.get(workerId);
        if (worker) {
            worker.running = false;
            worker.status = 'exited';
        }
    }

    async removeWorker(workerId: string): Promise<void> {
        this.workers.delete(workerId);
    }

    async listManagedWorkers(): Promise<WorkerInspection[]> {
        return [...this.workers.values()];
    }

    async inspectImage(image: string): Promise<ImageInspection> {
        return this.images.get(image) ?? { image, exists: true, sourceSha: null };
    }

    /** Test hook: an image this fake engine does not have (or one with a source sha). */
    setImage(image: string, inspection: { exists: boolean; sourceSha?: string | null }): void {
        this.images.set(image, { image, exists: inspection.exists, sourceSha: inspection.sourceSha ?? null });
    }

    async listWarmWorkers(): Promise<WarmWorkerInspection[]> {
        return this.pool.list();
    }

    async applyWarmPoolPlan(plan: { start: number; stop: readonly string[] }): Promise<void> {
        await this.pool.applyPlan(plan);
    }

    async putArchive(workerId: string, destinationPath: string, tar: Buffer): Promise<void> {
        if (!this.workers.has(workerId)) throw new Error(`Unknown fake worker ${workerId}`);
        const list = this.archives.get(workerId) ?? [];
        list.push({ path: destinationPath, tar });
        this.archives.set(workerId, list);
    }

    async exec(workerId: string, command: string[], options?: WorkerExecOptions): Promise<WorkerExecResult> {
        if (!this.workers.has(workerId)) throw new Error(`Unknown fake worker ${workerId}`);
        if (this.execHandler) return await this.execHandler(workerId, command, options);
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: '' };
    }
}
