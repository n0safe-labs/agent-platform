/**
 * Graceful shutdown state machine: stop accepting, wait for in-flight work,
 * checkpoint, then drain. The drain deadline bounds the wait; an expired drain or
 * checkpoint forces the stop. Clock is injectable and no timer is scheduled.
 */

import type { Clock } from '../safety/capability-token';

export type ShutdownPhase = 'running' | 'draining' | 'checkpointing' | 'drained' | 'forced';

export interface ShutdownOptions {
    clock?: Clock;
    drainTimeoutMs?: number;
    checkpointTimeoutMs?: number;
}

export interface ShutdownSnapshot {
    phase: ShutdownPhase;
    accepting: boolean;
    inFlight: number;
    startedAt?: number;
    drainDeadlineAt?: number;
    checkpointDeadlineAt?: number;
    /** Milliseconds left in the current phase's deadline, 0 when none applies. */
    remainingMs: number;
    forced: boolean;
}

export class GracefulShutdown {
    private readonly clock: Clock;
    private readonly drainTimeoutMs: number;
    private readonly checkpointTimeoutMs: number;
    private phase: ShutdownPhase = 'running';
    private inFlight = 0;
    private startedAt?: number;
    private drainDeadlineAt?: number;
    private checkpointDeadlineAt?: number;

    constructor(options: ShutdownOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.drainTimeoutMs = positive(options.drainTimeoutMs ?? 10_000, 'drainTimeoutMs');
        this.checkpointTimeoutMs = positive(options.checkpointTimeoutMs ?? 5_000, 'checkpointTimeoutMs');
    }

    canAccept(): boolean {
        return this.phase === 'running';
    }

    begin(): ShutdownSnapshot {
        if (this.phase !== 'running') return this.snapshot();
        const now = this.clock();
        this.phase = 'draining';
        this.startedAt = now;
        this.drainDeadlineAt = now + this.drainTimeoutMs;
        return this.snapshot();
    }

    /** Track a unit of work that started before the shutdown began. */
    arrive(): ShutdownSnapshot {
        if (this.phase === 'running' || this.phase === 'draining') this.inFlight += 1;
        return this.snapshot();
    }

    leave(): ShutdownSnapshot {
        if (this.inFlight > 0) this.inFlight -= 1;
        return this.tick();
    }

    /** Advance time-driven transitions: drained -> checkpointing -> forced. */
    tick(): ShutdownSnapshot {
        if (this.phase === 'draining') {
            const now = this.clock();
            if (this.drainDeadlineAt !== undefined && now >= this.drainDeadlineAt) return this.force();
            if (this.inFlight === 0) {
                this.phase = 'checkpointing';
                this.checkpointDeadlineAt = now + this.checkpointTimeoutMs;
            }
        } else if (this.phase === 'checkpointing') {
            const now = this.clock();
            if (this.checkpointDeadlineAt !== undefined && now >= this.checkpointDeadlineAt) return this.force();
        }
        return this.snapshot();
    }

    checkpointSaved(): ShutdownSnapshot {
        if (this.phase === 'checkpointing' || (this.phase === 'draining' && this.inFlight === 0)) {
            this.phase = 'drained';
            this.checkpointDeadlineAt = undefined;
        }
        return this.snapshot();
    }

    force(): ShutdownSnapshot {
        if (this.phase !== 'drained') this.phase = 'forced';
        return this.snapshot();
    }

    snapshot(): ShutdownSnapshot {
        return {
            phase: this.phase,
            accepting: this.canAccept(),
            inFlight: this.inFlight,
            startedAt: this.startedAt,
            drainDeadlineAt: this.drainDeadlineAt,
            checkpointDeadlineAt: this.checkpointDeadlineAt,
            remainingMs: this.remainingMs(),
            forced: this.phase === 'forced',
        };
    }

    private remainingMs(): number {
        const now = this.clock();
        if (this.phase === 'draining' && this.drainDeadlineAt !== undefined) {
            return Math.max(0, this.drainDeadlineAt - now);
        }
        if (this.phase === 'checkpointing' && this.checkpointDeadlineAt !== undefined) {
            return Math.max(0, this.checkpointDeadlineAt - now);
        }
        return 0;
    }
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}
