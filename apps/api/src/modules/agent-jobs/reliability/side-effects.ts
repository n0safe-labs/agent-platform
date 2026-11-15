/**
 * Job-scoped idempotent side-effect ledger. Keys are job + kind + payload hash,
 * so a replayed job reaches the same key and reuses the recorded outcome. The
 * pending -> applied|failed state machine, retry delay and attempt cap come from
 * the existing safety-side ledger; nothing is duplicated here.
 */

import {
    SideEffectLedger,
    type BeginOutcome,
    type SideEffectRecord,
    type SideEffectStatus,
} from '../safety/idempotency-ledger';
import type { Clock } from '../safety/capability-token';
import { stableHash } from './hash';

export interface JobSideEffectOptions {
    clock?: Clock;
    maxAttempts?: number;
    retryDelayMs?: number;
}

export interface JobSideEffectBegin {
    key: string;
    jobId: string;
    kind: string;
    dedupeHash: string;
}

export type BeginSideEffect = BeginOutcome & JobSideEffectBegin;

export class JobSideEffectLedger {
    private readonly ledger: SideEffectLedger;

    constructor(options: JobSideEffectOptions = {}) {
        this.ledger = new SideEffectLedger(options);
    }

    begin(jobId: string, kind: string, payload: unknown): BeginSideEffect {
        const key = sideEffectKey(jobId, kind, payload);
        return { ...this.ledger.begin(key), key, jobId, kind, dedupeHash: stableHash(payload) };
    }

    markApplied(jobId: string, kind: string, payload: unknown, result?: unknown): SideEffectRecord {
        return this.ledger.succeed(sideEffectKey(jobId, kind, payload), result);
    }

    markFailed(jobId: string, kind: string, payload: unknown, error: string): SideEffectRecord {
        return this.ledger.fail(sideEffectKey(jobId, kind, payload), error);
    }

    status(jobId: string, kind: string, payload: unknown): SideEffectRecord | undefined {
        return this.ledger.get(sideEffectKey(jobId, kind, payload));
    }

    record(key: string): SideEffectRecord | undefined {
        return this.ledger.get(key);
    }

    entries(): SideEffectRecord[] {
        return this.ledger.entries();
    }

    counts(): Record<SideEffectStatus, number> {
        const counts: Record<SideEffectStatus, number> = { pending: 0, applied: 0, failed: 0 };
        for (const record of this.ledger.entries()) counts[record.status] += 1;
        return counts;
    }
}

export function sideEffectKey(jobId: string, kind: string, payload: unknown): string {
    if (!jobId) throw new Error('side effect jobId must be a non-empty string');
    if (!kind) throw new Error('side effect kind must be a non-empty string');
    return `${jobId}:${kind}:${stableHash(payload)}`;
}
