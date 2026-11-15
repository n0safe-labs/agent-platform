/**
 * In-memory idempotency ledger for side effects. Keys move
 * pending -> applied | failed. Applied keys replay; failed keys retry after a
 * delay and within a max attempt count. Clock is injectable.
 */

import type { Clock } from './capability-token';

export type SideEffectStatus = 'pending' | 'applied' | 'failed';

export interface SideEffectRecord {
    key: string;
    status: SideEffectStatus;
    attempts: number;
    result?: unknown;
    error?: string;
    updatedAt: number;
    lastAttemptAt: number;
}

export type BeginOutcome =
    | { status: 'acquired'; record: SideEffectRecord }
    | { status: 'replayed'; record: SideEffectRecord }
    | { status: 'in-flight'; record: SideEffectRecord }
    | { status: 'retry-denied'; retryAfterMs: number; record: SideEffectRecord };

export interface LedgerOptions {
    clock?: Clock;
    maxAttempts?: number;
    retryDelayMs?: number;
}

export class SideEffectLedger {
    private readonly clock: Clock;
    private readonly maxAttempts: number;
    private readonly retryDelayMs: number;
    private readonly records = new Map<string, SideEffectRecord>();

    constructor(options: LedgerOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
        this.retryDelayMs = Math.max(0, options.retryDelayMs ?? 1_000);
    }

    begin(key: string): BeginOutcome {
        assertKey(key);
        const now = this.clock();
        const existing = this.records.get(key);

        if (!existing) {
            const record = this.fresh(key, now, 1);
            this.records.set(key, record);
            return { status: 'acquired', record };
        }

        if (existing.status === 'applied') return { status: 'replayed', record: existing };
        if (existing.status === 'pending') return { status: 'in-flight', record: existing };

        if (existing.attempts >= this.maxAttempts) {
            return { status: 'retry-denied', retryAfterMs: 0, record: existing };
        }
        const readyAt = existing.lastAttemptAt + this.retryDelayMs;
        if (now < readyAt) {
            return { status: 'retry-denied', retryAfterMs: readyAt - now, record: existing };
        }

        const record: SideEffectRecord = {
            ...existing,
            status: 'pending',
            attempts: existing.attempts + 1,
            error: undefined,
            updatedAt: now,
            lastAttemptAt: now,
        };
        this.records.set(key, record);
        return { status: 'acquired', record };
    }

    succeed(key: string, result?: unknown): SideEffectRecord {
        const record = this.require(key);
        if (record.status === 'applied') return record;
        if (record.status !== 'pending') throw new Error(`cannot mark failed side effect ${key} as applied`);
        const updated: SideEffectRecord = {
            ...record,
            status: 'applied',
            result,
            error: undefined,
            updatedAt: this.clock(),
        };
        this.records.set(key, updated);
        return updated;
    }

    fail(key: string, error: string): SideEffectRecord {
        const record = this.require(key);
        if (record.status === 'applied') throw new Error(`cannot mark applied side effect ${key} as failed`);
        const updated: SideEffectRecord = {
            ...record,
            status: 'failed',
            error,
            updatedAt: this.clock(),
        };
        this.records.set(key, updated);
        return updated;
    }

    get(key: string): SideEffectRecord | undefined {
        return this.records.get(key);
    }

    entries(): SideEffectRecord[] {
        return [...this.records.values()];
    }

    private fresh(key: string, now: number, attempts: number): SideEffectRecord {
        return { key, status: 'pending', attempts, updatedAt: now, lastAttemptAt: now };
    }

    private require(key: string): SideEffectRecord {
        const record = this.records.get(key);
        if (!record) throw new Error(`unknown side effect key: ${key}`);
        return record;
    }
}

function assertKey(key: string): void {
    if (typeof key !== 'string' || key.length === 0) throw new Error('side effect key must be a non-empty string');
}
