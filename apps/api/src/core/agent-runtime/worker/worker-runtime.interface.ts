/**
 * Runtime abstraction for job workers. The controller only ever talks to this
 * interface, so local Docker, Swarm or a fake test runtime are interchangeable.
 */

export interface WorkerSpec {
    jobId: string;
    name: string;
    image: string;
    env: Record<string, string>;
    labels?: Record<string, string>;
    networkName?: string;
    cpus?: string;
    memoryMb?: number;
    pidsLimit?: number;
    command?: string[];
    /** `name:ip` entries for the worker's hosts file (`host.docker.internal:host-gateway` reaches the machine running Docker). */
    extraHosts?: string[];
}

export interface WorkerHandle {
    workerId: string;
    containerId: string;
    name: string;
    runtime: string;
}

export interface WorkerInspection {
    workerId: string;
    jobId?: string;
    name: string;
    running: boolean;
    status: string;
    startedAt?: string;
}

/** What the engine knows about an image, without creating anything. */
export interface ImageInspection {
    image: string;
    exists: boolean;
    /** Source revision from the image labels, when the build recorded one. */
    sourceSha?: string | null;
}

/** A pre-created worker the runtime keeps for the next job (see `warm-pool.ts`). */
export interface WarmWorkerInspection {
    id: string;
    state: 'idle' | 'busy' | 'draining';
    idleSince?: number;
}

export interface WorkerExecOptions {
    /** Hard cap on captured stdout; exceeding it fails the exec (never truncates silently). */
    maxStdoutBytes?: number;
    timeoutMs?: number;
    workingDir?: string;
    /** Extra environment for this exec only. Never include secrets. */
    env?: Record<string, string>;
}

export interface WorkerExecResult {
    exitCode: number;
    stdout: Buffer;
    stderr: string;
}

export interface WorkerRuntime {
    readonly name: string;
    healthCheck(): Promise<{ ok: boolean; detail?: string }>;
    createWorker(spec: WorkerSpec): Promise<WorkerHandle>;
    startWorker(workerId: string): Promise<void>;
    inspectWorker(workerId: string): Promise<WorkerInspection | null>;
    stopWorker(workerId: string, timeoutSeconds?: number): Promise<void>;
    removeWorker(workerId: string): Promise<void>;
    listManagedWorkers(): Promise<WorkerInspection[]>;
    /**
     * Look up an image on the engine before a job may create a container. Optional: a runtime without the probe is
     * preflighted by the create call itself.
     */
    inspectImage?(image: string): Promise<ImageInspection>;
    /** Pre-created workers the runtime holds (only runtimes that implement the warm pool). */
    listWarmWorkers?(): Promise<WarmWorkerInspection[]>;
    /** Apply the scheduler's warm-pool plan (only runtimes that implement the warm pool). */
    applyWarmPoolPlan?(plan: { start: number; stop: readonly string[] }): Promise<void>;
    /**
     * Copy a tar archive INTO the worker (used to seed the checkout). Goes through
     * the engine API: no host bind mounts, no credentials in the worker.
     */
    putArchive(workerId: string, destinationPath: string, tar: Buffer): Promise<void>;
    /**
     * Run a command inside the worker with a bounded output (used to collect the
     * result diff). Job-scoped: addressed by worker id, authenticated by the engine.
     */
    exec(workerId: string, command: string[], options?: WorkerExecOptions): Promise<WorkerExecResult>;
}

export const WORKER_RUNTIME = 'WORKER_RUNTIME';
