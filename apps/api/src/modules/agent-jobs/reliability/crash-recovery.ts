/**
 * Crash recovery policy: turns persisted run metadata into one decision, either
 * resume from a checkpoint, retry from the start, or fail. Pure and deterministic
 * so recovery runs the same way in tests and production.
 */

import type { Clock } from '../safety/capability-token';

export type JobRunState =
    | 'queued'
    | 'running'
    | 'awaiting-approval'
    | 'tool-executing'
    | 'checkpointed'
    | 'completed'
    | 'failed';

export interface RecoveryCheckpoint {
    id?: string;
    at: number;
    resumable: boolean;
    phase?: string;
}

export interface RecoveryMetadata {
    state: JobRunState;
    attempts: number;
    checkpoint?: RecoveryCheckpoint | null;
    toolCallInFlight?: { id: string; startedAt: number } | null;
    /** Whether side effects are known done, untouched, or unknown after a crash. */
    sideEffects?: 'none' | 'committed' | 'uncertain';
    lastHeartbeatAt?: number;
}

export type RecoveryAction = 'resume' | 'retry' | 'fail';

export interface RecoveryDecision {
    action: RecoveryAction;
    reason: string;
    attempt: number;
    nextAttempt?: number;
    maxAttempts: number;
    resumeFrom?: string;
}

export interface CrashRecoveryOptions {
    clock?: Clock;
    maxAttempts?: number;
    /** A checkpoint older than this is not trusted for resume. */
    maxCheckpointAgeMs?: number;
}

export class CrashRecoveryPolicy {
    private readonly clock: Clock;
    private readonly maxAttempts: number;
    private readonly maxCheckpointAgeMs: number;

    constructor(options: CrashRecoveryOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.maxAttempts = positiveInt(options.maxAttempts ?? 3, 'maxAttempts');
        this.maxCheckpointAgeMs = positive(options.maxCheckpointAgeMs ?? 60 * 60_000, 'maxCheckpointAgeMs');
    }

    decide(metadata: RecoveryMetadata): RecoveryDecision {
        if (!Number.isInteger(metadata.attempts) || metadata.attempts < 0) {
            throw new Error('attempts must be a non-negative integer');
        }
        const base = { attempt: metadata.attempts, maxAttempts: this.maxAttempts };

        if (metadata.state === 'completed' || metadata.state === 'failed') {
            return { ...base, action: 'fail', reason: `terminal-state:${metadata.state}` };
        }
        if (metadata.sideEffects === 'uncertain') {
            return { ...base, action: 'fail', reason: 'side-effects-uncertain' };
        }
        if (metadata.attempts >= this.maxAttempts) {
            return { ...base, action: 'fail', reason: 'attempts-exhausted' };
        }

        const retry = (reason: string): RecoveryDecision => ({
            ...base,
            action: 'retry',
            reason,
            nextAttempt: metadata.attempts + 1,
        });

        if (metadata.toolCallInFlight) return retry('tool-call-interrupted');

        const checkpoint = metadata.checkpoint;
        if (checkpoint && checkpoint.resumable && !this.checkpointExpired(checkpoint)) {
            const resumeFrom = checkpoint.id ?? checkpoint.phase ?? 'checkpoint';
            return {
                ...base,
                action: 'resume',
                reason: 'checkpoint-resumable',
                nextAttempt: metadata.attempts + 1,
                resumeFrom,
            };
        }
        if (metadata.state === 'awaiting-approval') {
            return { ...base, action: 'resume', reason: 'awaiting-approval', nextAttempt: metadata.attempts + 1 };
        }
        if (checkpoint && !checkpoint.resumable) return retry('checkpoint-not-resumable');
        if (checkpoint) return retry('checkpoint-expired');
        return retry('no-usable-checkpoint');
    }

    private checkpointExpired(checkpoint: RecoveryCheckpoint): boolean {
        return this.clock() - checkpoint.at > this.maxCheckpointAgeMs;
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
