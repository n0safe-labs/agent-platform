/**
 * Heartbeat watchdog: tracks the last beat per worker and escalates silence
 * from healthy to suspect to lost. Inspect is pure; sweep reports only state
 * transitions since the previous sweep. Clock is injectable.
 */

import type { Clock } from '../safety/capability-token';

export type WorkerHealthState = 'healthy' | 'suspect' | 'lost';

export interface WatchdogOptions {
    clock?: Clock;
    /** Silence beyond this is a suspicion. */
    suspectAfterMs?: number;
    /** Silence beyond this is a lost worker. */
    lostAfterMs?: number;
}

export interface WorkerHealth {
    workerId: string;
    state: WorkerHealthState;
    escalation: 0 | 1 | 2;
    lastBeatAt: number;
    silentForMs: number;
    /** Milliseconds until the next escalation, 0 once lost. */
    nextEscalationInMs: number;
}

export interface WorkerTransition {
    workerId: string;
    from: WorkerHealthState;
    to: WorkerHealthState;
    silentForMs: number;
}

export class HeartbeatWatchdog {
    private readonly clock: Clock;
    private readonly suspectAfterMs: number;
    private readonly lostAfterMs: number;
    private readonly lastBeats = new Map<string, number>();
    private readonly reported = new Map<string, WorkerHealthState>();

    constructor(options: WatchdogOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.suspectAfterMs = positive(options.suspectAfterMs ?? 30_000, 'suspectAfterMs');
        this.lostAfterMs = positive(options.lostAfterMs ?? 120_000, 'lostAfterMs');
        if (this.lostAfterMs <= this.suspectAfterMs) throw new Error('lostAfterMs must be greater than suspectAfterMs');
    }

    beat(workerId: string, at?: number): WorkerHealth {
        assertWorker(workerId);
        this.lastBeats.set(workerId, at ?? this.clock());
        return this.inspect(workerId) as WorkerHealth;
    }

    inspect(workerId: string): WorkerHealth | undefined {
        const lastBeatAt = this.lastBeats.get(workerId);
        if (lastBeatAt === undefined) return undefined;
        return this.health(workerId, lastBeatAt);
    }

    /** Report transitions since the last sweep; recovered workers surface too. */
    sweep(): WorkerTransition[] {
        const transitions: WorkerTransition[] = [];
        for (const workerId of this.lastBeats.keys()) {
            const health = this.inspect(workerId) as WorkerHealth;
            const previous = this.reported.get(workerId) ?? 'healthy';
            if (health.state !== previous) {
                transitions.push({
                    workerId,
                    from: previous,
                    to: health.state,
                    silentForMs: health.silentForMs,
                });
                this.reported.set(workerId, health.state);
            }
        }
        return transitions;
    }

    workers(): WorkerHealth[] {
        return [...this.lastBeats.keys()].map((workerId) => this.inspect(workerId) as WorkerHealth);
    }

    remove(workerId: string): boolean {
        this.reported.delete(workerId);
        return this.lastBeats.delete(workerId);
    }

    private health(workerId: string, lastBeatAt: number): WorkerHealth {
        const silentForMs = Math.max(0, this.clock() - lastBeatAt);
        if (silentForMs >= this.lostAfterMs) {
            return { workerId, state: 'lost', escalation: 2, lastBeatAt, silentForMs, nextEscalationInMs: 0 };
        }
        if (silentForMs >= this.suspectAfterMs) {
            return {
                workerId,
                state: 'suspect',
                escalation: 1,
                lastBeatAt,
                silentForMs,
                nextEscalationInMs: this.lostAfterMs - silentForMs,
            };
        }
        return {
            workerId,
            state: 'healthy',
            escalation: 0,
            lastBeatAt,
            silentForMs,
            nextEscalationInMs: this.suspectAfterMs - silentForMs,
        };
    }
}

function assertWorker(workerId: string): void {
    if (typeof workerId !== 'string' || workerId.length === 0) {
        throw new Error('worker id must be a non-empty string');
    }
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}
