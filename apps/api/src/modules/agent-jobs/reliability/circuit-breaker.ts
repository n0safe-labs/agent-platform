/**
 * Circuit breaker: closed counts consecutive failures, open denies calls for a
 * cooldown, half-open admits a bounded number of probes and closes after enough
 * successes or reopens on the first failure. Clock is injectable.
 */

import type { Clock } from '../safety/capability-token';

export type BreakerState = 'closed' | 'open' | 'half-open';

export interface BreakerOptions {
    clock?: Clock;
    failureThreshold?: number;
    successThreshold?: number;
    cooldownMs?: number;
    halfOpenMaxCalls?: number;
}

export interface BreakerSnapshot {
    state: BreakerState;
    failures: number;
    halfOpenSuccesses: number;
    halfOpenCalls: number;
    openedAt?: number;
    retryAfterMs: number;
}

export type BreakerPermit =
    | { allowed: true; state: BreakerState }
    | { allowed: false; state: 'open' | 'half-open'; retryAfterMs: number };

export class CircuitBreaker {
    private readonly clock: Clock;
    private readonly failureThreshold: number;
    private readonly successThreshold: number;
    private readonly cooldownMs: number;
    private readonly halfOpenMaxCalls: number;
    private state: BreakerState = 'closed';
    private failures = 0;
    private halfOpenSuccesses = 0;
    private halfOpenCalls = 0;
    private openedAt?: number;

    constructor(options: BreakerOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.failureThreshold = positiveInt(options.failureThreshold ?? 5, 'failureThreshold');
        this.successThreshold = positiveInt(options.successThreshold ?? 2, 'successThreshold');
        this.cooldownMs = positive(options.cooldownMs ?? 30_000, 'cooldownMs');
        this.halfOpenMaxCalls = positiveInt(options.halfOpenMaxCalls ?? 1, 'halfOpenMaxCalls');
    }

    /** Ask for a permit. Opening the cooldown on read makes the clock the only source of time. */
    allow(): BreakerPermit {
        if (this.state === 'open' && this.cooldownElapsed()) this.transitionToHalfOpen();
        if (this.state === 'closed') return { allowed: true, state: 'closed' };
        if (this.state === 'half-open' && this.halfOpenCalls < this.halfOpenMaxCalls) {
            this.halfOpenCalls += 1;
            return { allowed: true, state: 'half-open' };
        }
        return { allowed: false, state: this.state === 'half-open' ? 'half-open' : 'open', retryAfterMs: this.retryAfterMs() };
    }

    recordSuccess(): BreakerSnapshot {
        if (this.state === 'closed') {
            this.failures = 0;
        } else if (this.state === 'half-open') {
            this.halfOpenCalls = Math.max(0, this.halfOpenCalls - 1);
            this.halfOpenSuccesses += 1;
            if (this.halfOpenSuccesses >= this.successThreshold) this.close();
        }
        return this.snapshot();
    }

    recordFailure(): BreakerSnapshot {
        if (this.state === 'closed') {
            this.failures += 1;
            if (this.failures >= this.failureThreshold) this.open();
        } else if (this.state === 'half-open') {
            this.halfOpenCalls = Math.max(0, this.halfOpenCalls - 1);
            this.open();
        }
        return this.snapshot();
    }

    snapshot(): BreakerSnapshot {
        return {
            state: this.state,
            failures: this.failures,
            halfOpenSuccesses: this.halfOpenSuccesses,
            halfOpenCalls: this.halfOpenCalls,
            openedAt: this.openedAt,
            retryAfterMs: this.state === 'open' ? this.retryAfterMs() : 0,
        };
    }

    reset(): BreakerSnapshot {
        this.close();
        return this.snapshot();
    }

    private open(): void {
        this.state = 'open';
        this.openedAt = this.clock();
        this.failures = 0;
        this.halfOpenSuccesses = 0;
        this.halfOpenCalls = 0;
    }

    private close(): void {
        this.state = 'closed';
        this.openedAt = undefined;
        this.failures = 0;
        this.halfOpenSuccesses = 0;
        this.halfOpenCalls = 0;
    }

    private transitionToHalfOpen(): void {
        this.state = 'half-open';
        this.halfOpenSuccesses = 0;
        this.halfOpenCalls = 0;
    }

    private cooldownElapsed(): boolean {
        return this.openedAt !== undefined && this.clock() >= this.openedAt + this.cooldownMs;
    }

    private retryAfterMs(): number {
        if (this.openedAt === undefined) return 0;
        return Math.max(0, this.openedAt + this.cooldownMs - this.clock());
    }
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}

function positiveInt(value: number, name: string): number {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
}
