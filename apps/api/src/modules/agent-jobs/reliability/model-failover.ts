/**
 * Model failover: pick the first healthy provider in a fixed order, cool down
 * providers on retryable failures, and let request-shape/auth errors fail fast.
 * No network calls; callers report outcomes.
 */

import type { Clock } from '../safety/capability-token';

export type ModelErrorClass =
    | 'rate-limit'
    | 'timeout'
    | 'overloaded'
    | 'server'
    | 'auth'
    | 'invalid-request'
    | 'content';

export interface ModelTarget {
    provider: string;
    model: string;
}

export type ChooseResult =
    | { status: 'selected'; target: ModelTarget; key: string }
    | { status: 'exhausted'; retryAfterMs: number };

export interface FailoverOptions {
    clock?: Clock;
    targets: ModelTarget[];
    cooldownMs?: number;
    /** Override the default retryable classes. */
    retryable?: ModelErrorClass[];
}

export interface FailoverSummary {
    total: number;
    available: number;
    cooling: number;
    minRetryAfterMs: number;
}

const DEFAULT_RETRYABLE: ModelErrorClass[] = ['rate-limit', 'timeout', 'overloaded', 'server'];

export class ModelFailover {
    private readonly clock: Clock;
    private readonly targets: ModelTarget[];
    private readonly cooldownMs: number;
    private readonly retryable: Set<ModelErrorClass>;
    private readonly cooldownUntil = new Map<string, number>();

    constructor(options: FailoverOptions) {
        if (!Array.isArray(options.targets) || options.targets.length === 0) {
            throw new Error('failover targets must be a non-empty array');
        }
        this.clock = options.clock ?? Date.now;
        this.targets = options.targets.map((target) => ({ ...target }));
        this.cooldownMs = positive(options.cooldownMs ?? 30_000, 'cooldownMs');
        this.retryable = new Set(options.retryable ?? DEFAULT_RETRYABLE);
    }

    /** First target not cooling and not explicitly skipped. */
    choose(skip: string[] = []): ChooseResult {
        const now = this.clock();
        const skipped = new Set(skip);
        let minWait = Number.POSITIVE_INFINITY;
        for (const target of this.targets) {
            const key = targetKey(target);
            if (skipped.has(key)) continue;
            const until = this.cooldownUntil.get(key);
            if (until !== undefined) {
                if (until > now) {
                    minWait = Math.min(minWait, until - now);
                    continue;
                }
                this.cooldownUntil.delete(key);
            }
            return { status: 'selected', target: { ...target }, key };
        }
        return {
            status: 'exhausted',
            retryAfterMs: Number.isFinite(minWait) ? minWait : 0,
        };
    }

    /** Share the failure class and register a cooldown when it is retryable. */
    recordFailure(
        target: ModelTarget,
        errorClass: ModelErrorClass,
    ): { retryable: boolean; cooldownUntil?: number } {
        if (!this.retryable.has(errorClass)) return { retryable: false };
        const until = this.clock() + this.cooldownMs;
        this.cooldownUntil.set(targetKey(target), until);
        return { retryable: true, cooldownUntil: until };
    }

    recordSuccess(target: ModelTarget): void {
        this.cooldownUntil.delete(targetKey(target));
    }

    isRetryable(errorClass: ModelErrorClass): boolean {
        return this.retryable.has(errorClass);
    }

    cooldownFor(target: ModelTarget): number {
        return Math.max(0, (this.cooldownUntil.get(targetKey(target)) ?? 0) - this.clock());
    }

    summary(): FailoverSummary {
        const now = this.clock();
        let cooling = 0;
        let minRetryAfterMs = Number.POSITIVE_INFINITY;
        for (const target of this.targets) {
            const until = this.cooldownUntil.get(targetKey(target));
            if (until === undefined || until <= now) continue;
            cooling += 1;
            minRetryAfterMs = Math.min(minRetryAfterMs, until - now);
        }
        return {
            total: this.targets.length,
            available: this.targets.length - cooling,
            cooling,
            minRetryAfterMs: Number.isFinite(minRetryAfterMs) ? minRetryAfterMs : 0,
        };
    }
}

export function targetKey(target: ModelTarget): string {
    return `${target.provider}:${target.model}`;
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}
