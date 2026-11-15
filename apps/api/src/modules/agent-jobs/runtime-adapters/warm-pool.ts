/**
 * Warm pool planner (pure).
 *
 * No containers are created here: the caller applies `start` / `stop`. The target is `desired` clamped to `min`/`max`.
 * Idle workers past `idleTtlMs` are recycled so pre-warmed workers do not serve a stale image; replacements are counted
 * in `start`. Busy and draining workers are never stopped, and draining workers do not count towards the target.
 */

export type WarmWorkerState = 'idle' | 'busy' | 'draining';

export interface WarmWorker {
    id: string;
    state: WarmWorkerState;
    /** Epoch milliseconds when the worker last became idle. Missing means "just now". */
    idleSince?: number;
}

export interface WarmPoolPolicy {
    desired: number;
    min: number;
    max: number;
    idleTtlMs: number;
}

export interface WarmPoolPlan {
    target: number;
    start: number;
    stop: string[];
    keep: string[];
    draining: string[];
    reason: string;
}

const integer = (value: number, label: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
        throw new RangeError(`${label} must be a non-negative integer`);
    }
    return value;
};

const byAgeThenId = (a: WarmWorker, b: WarmWorker): number =>
    (a.idleSince ?? 0) - (b.idleSince ?? 0) || a.id.localeCompare(b.id);

export function planWarmPool(workers: readonly WarmWorker[], policy: WarmPoolPolicy, now: number): WarmPoolPlan {
    if (!Array.isArray(workers)) throw new TypeError('warm workers must be an array');
    if (!policy || typeof policy !== 'object') throw new TypeError('warm pool policy must be an object');
    const desired = integer(policy.desired, 'desired');
    const min = integer(policy.min, 'min');
    const max = integer(policy.max, 'max');
    const idleTtlMs = integer(policy.idleTtlMs, 'idleTtlMs');
    if (min > max) throw new RangeError('warm pool min must not exceed max');
    if (!Number.isFinite(now)) throw new RangeError('warm pool clock must be finite');

    const target = Math.min(max, Math.max(min, desired));
    const seen = new Set<string>();
    const draining: string[] = [];
    const available: WarmWorker[] = [];

    for (const worker of workers) {
        if (!worker || typeof worker.id !== 'string' || worker.id.trim() === '') {
            throw new TypeError('each warm worker needs a non-empty id');
        }
        if (seen.has(worker.id)) throw new RangeError(`duplicate warm worker "${worker.id}"`);
        seen.add(worker.id);
        if (worker.idleSince !== undefined && (!Number.isFinite(worker.idleSince) || worker.idleSince < 0)) {
            throw new RangeError(`warm worker "${worker.id}" has an invalid idleSince`);
        }
        if (worker.state !== 'idle' && worker.state !== 'busy' && worker.state !== 'draining') {
            throw new TypeError(`warm worker "${worker.id}" has an invalid state`);
        }
        if (worker.state === 'draining') draining.push(worker.id);
        else available.push(worker);
    }

    const idle = available.filter((worker) => worker.state === 'idle');
    const expired = idle.filter((worker) => now - (worker.idleSince ?? now) >= idleTtlMs).sort(byAgeThenId);
    const stops = new Set(expired.map((worker) => worker.id));
    let remaining = available.length - stops.size;

    // Above target, retire the oldest idle workers too. Busy workers stay until their job finishes.
    if (remaining > target) {
        const rest = idle.filter((worker) => !stops.has(worker.id)).sort(byAgeThenId);
        for (const worker of rest) {
            if (remaining <= target) break;
            stops.add(worker.id);
            remaining -= 1;
        }
    }

    const start = Math.max(0, target - remaining);
    const stop = [...stops].sort();
    const keep = available.filter((worker) => !stops.has(worker.id)).map((worker) => worker.id).sort();
    draining.sort();

    const reason =
        start === 0 && stop.length === 0
            ? `target ${target}: ${keep.length} warm worker(s) stay`
            : `target ${target}: start ${start}, stop ${stop.length}${expired.length ? ` (${expired.length} idle past TTL)` : ''}`;

    return { target, start, stop, keep, draining, reason };
}
