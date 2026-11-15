/**
 * Deterministic sliding-window rate limiter keyed by tool/project/agent.
 * The clock is injectable; no timers, no background pruning.
 */

import type { Clock } from './capability-token';

export interface RateLimitOptions {
    clock?: Clock;
}

export interface RateLimitDecision {
    allowed: boolean;
    /** Why the call was denied; unset when allowed. */
    reason?: 'rate-limit-exceeded';
    remaining: number;
    /** Milliseconds until enough capacity frees up; 0 when allowed. */
    retryAfterMs: number;
}

interface WindowState {
    hits: number[];
}

export class SlidingWindowRateLimiter {
    private readonly clock: Clock;
    private readonly windows = new Map<string, WindowState>();

    constructor(options: RateLimitOptions = {}) {
        this.clock = options.clock ?? Date.now;
    }

    acquire(key: string, limit: number, windowMs: number, cost = 1): RateLimitDecision {
        assertPositiveInteger(limit, 'limit');
        assertPositiveInteger(windowMs, 'windowMs');
        assertPositiveInteger(cost, 'cost');
        if (key.length === 0) throw new Error('rate limit key must not be empty');

        const now = this.clock();
        const state = this.windows.get(key) ?? { hits: [] };
        this.windows.set(key, state);
        prune(state, now, windowMs);

        if (state.hits.length + cost <= limit) {
            for (let i = 0; i < cost; i += 1) state.hits.push(now);
            return {
                allowed: true,
                remaining: limit - state.hits.length,
                retryAfterMs: 0,
            };
        }

        const needed = state.hits.length + cost - limit;
        const freeingHit = state.hits[needed - 1];
        return {
            allowed: false,
            reason: 'rate-limit-exceeded',
            remaining: Math.max(0, limit - state.hits.length),
            retryAfterMs: Math.max(0, freeingHit + windowMs - now),
        };
    }

    peek(key: string, limit: number, windowMs: number): { used: number; remaining: number } {
        assertPositiveInteger(limit, 'limit');
        assertPositiveInteger(windowMs, 'windowMs');
        const state = this.windows.get(key);
        if (!state) return { used: 0, remaining: limit };
        prune(state, this.clock(), windowMs);
        return { used: state.hits.length, remaining: Math.max(0, limit - state.hits.length) };
    }

    reset(key?: string): void {
        if (key === undefined) this.windows.clear();
        else this.windows.delete(key);
    }
}

function prune(state: WindowState, now: number, windowMs: number): void {
    const cutoff = now - windowMs;
    let firstKept = 0;
    while (firstKept < state.hits.length && state.hits[firstKept] <= cutoff) firstKept += 1;
    if (firstKept > 0) state.hits.splice(0, firstKept);
}

function assertPositiveInteger(value: number, name: string): void {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
}
