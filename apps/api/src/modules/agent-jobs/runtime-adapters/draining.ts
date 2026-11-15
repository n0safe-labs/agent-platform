/**
 * Worker draining state machine.
 *
 * `accepting` takes new tasks; `draining` refuses them and waits for in-flight work; `drained` is terminal. Releasing a
 * task is idempotent in the sense that an unknown task is reported false rather than corrupting the count.
 */

export type DrainState = 'accepting' | 'draining' | 'drained';

export interface DrainSnapshot {
    workerId: string;
    state: DrainState;
    inFlight: number;
    tasks: string[];
}

export type AcquireOutcome =
    | { ok: true; taskId: string }
    | { ok: false; reason: 'draining' | 'drained' | 'duplicate-task' };

export class WorkerDrain {
    private currentState: DrainState = 'accepting';
    private readonly tasks = new Set<string>();

    constructor(readonly workerId: string) {
        if (typeof workerId !== 'string' || workerId.trim() === '') throw new TypeError('worker id is required');
    }

    get state(): DrainState {
        return this.currentState;
    }

    get inFlight(): number {
        return this.tasks.size;
    }

    acquire(taskId: string): AcquireOutcome {
        if (typeof taskId !== 'string' || taskId.trim() === '') throw new TypeError('task id is required');
        if (this.currentState === 'draining') return { ok: false, reason: 'draining' };
        if (this.currentState === 'drained') return { ok: false, reason: 'drained' };
        if (this.tasks.has(taskId)) return { ok: false, reason: 'duplicate-task' };
        this.tasks.add(taskId);
        return { ok: true, taskId };
    }

    /** False when the task was not in flight; the count never goes negative. */
    release(taskId: string): boolean {
        if (typeof taskId !== 'string' || taskId.trim() === '') throw new TypeError('task id is required');
        if (!this.tasks.delete(taskId)) return false;
        if (this.currentState === 'draining' && this.tasks.size === 0) this.currentState = 'drained';
        return true;
    }

    /** Idempotent. With no in-flight work the worker goes straight to `drained`. */
    beginDrain(): DrainState {
        if (this.currentState === 'accepting') {
            this.currentState = this.tasks.size === 0 ? 'drained' : 'draining';
        }
        return this.currentState;
    }

    snapshot(): DrainSnapshot {
        return {
            workerId: this.workerId,
            state: this.currentState,
            inFlight: this.tasks.size,
            tasks: [...this.tasks].sort(),
        };
    }
}
