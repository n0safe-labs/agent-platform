import { describe, expect, it } from 'vitest';
import { CrashRecoveryPolicy, type RecoveryMetadata } from './crash-recovery';

function setup(options: { maxAttempts?: number; maxCheckpointAgeMs?: number } = {}) {
    const now = 1_000_000;
    return new CrashRecoveryPolicy({ clock: () => now, maxAttempts: 3, maxCheckpointAgeMs: 10_000, ...options });
}

function metadata(overrides: Partial<RecoveryMetadata> = {}): RecoveryMetadata {
    return { state: 'running', attempts: 1, ...overrides };
}

describe('CrashRecoveryPolicy', () => {
    it('stops on terminal states', () => {
        const policy = setup();
        expect(policy.decide(metadata({ state: 'completed' }))).toMatchObject({
            action: 'fail',
            reason: 'terminal-state:completed',
        });
        expect(policy.decide(metadata({ state: 'failed' }))).toMatchObject({
            action: 'fail',
            reason: 'terminal-state:failed',
        });
    });

    it('fails once the attempt cap is spent', () => {
        const policy = setup({ maxAttempts: 3 });
        expect(policy.decide(metadata({ attempts: 3 }))).toEqual({
            action: 'fail',
            reason: 'attempts-exhausted',
            attempt: 3,
            maxAttempts: 3,
        });
    });

    it('refuses to replay when side effects are uncertain', () => {
        const policy = setup();
        expect(policy.decide(metadata({ sideEffects: 'uncertain' }))).toMatchObject({
            action: 'fail',
            reason: 'side-effects-uncertain',
        });
    });

    it('resumes from a fresh resumable checkpoint', () => {
        const policy = setup();
        expect(
            policy.decide(
                metadata({
                    checkpoint: { id: 'cp-7', at: 995_000, resumable: true, phase: 'tool-loop' },
                    sideEffects: 'committed',
                }),
            ),
        ).toEqual({
            action: 'resume',
            reason: 'checkpoint-resumable',
            attempt: 1,
            nextAttempt: 2,
            maxAttempts: 3,
            resumeFrom: 'cp-7',
        });
    });

    it('falls back to the checkpoint phase when it has no id', () => {
        const policy = setup();
        expect(policy.decide(metadata({ checkpoint: { at: 995_000, resumable: true, phase: 'tool-loop' } }))).toMatchObject({
            action: 'resume',
            resumeFrom: 'tool-loop',
        });
    });

    it('retries instead of resuming when the checkpoint is stale', () => {
        const policy = setup({ maxCheckpointAgeMs: 10_000 });
        expect(
            policy.decide(metadata({ checkpoint: { id: 'old', at: 900_000, resumable: true } })),
        ).toMatchObject({
            action: 'retry',
            reason: 'checkpoint-expired',
            nextAttempt: 2,
        });
    });

    it('prefers a retry when a tool call was interrupted', () => {
        const policy = setup();
        expect(
            policy.decide(
                metadata({
                    checkpoint: { id: 'cp', at: 995_000, resumable: true },
                    toolCallInFlight: { id: 'call-1', startedAt: 999_000 },
                }),
            ),
        ).toMatchObject({ action: 'retry', reason: 'tool-call-interrupted', nextAttempt: 2 });
    });

    it('resumes parked approval waits and retries runs without a checkpoint', () => {
        const policy = setup();
        expect(policy.decide(metadata({ state: 'awaiting-approval', attempts: 0 }))).toMatchObject({
            action: 'resume',
            reason: 'awaiting-approval',
            nextAttempt: 1,
        });
        expect(policy.decide(metadata({ state: 'queued' }))).toMatchObject({
            action: 'retry',
            reason: 'no-usable-checkpoint',
        });
        expect(
            policy.decide(metadata({ checkpoint: { id: 'x', at: 995_000, resumable: false } })),
        ).toMatchObject({ action: 'retry', reason: 'checkpoint-not-resumable' });
    });

    it('validates attempts and options', () => {
        const policy = setup();
        expect(() => policy.decide(metadata({ attempts: -1 }))).toThrow(/attempts/);
        expect(() => setup({ maxAttempts: 0 })).toThrow(/maxAttempts/);
        expect(() => setup({ maxCheckpointAgeMs: 0 })).toThrow(/maxCheckpointAgeMs/);
    });
});
