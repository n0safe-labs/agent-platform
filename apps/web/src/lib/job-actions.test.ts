import { describe, expect, it } from 'vitest';
import { canExplainFailure, canHandOff, failureCopyText, failureExplanationPrompt, handoffIdempotencyKey, latestToolErrors, type JobActionJob } from './job-actions';

const failed: JobActionJob = {
    id: '11111111-1111-4111-8111-111111111111',
    state: 'FAILED',
    role: 'investigator',
    repositoryFullName: 'acme/api',
    sourceRef: 'acme/api#42',
    issueTitle: 'Fix checkout',
    failureKind: 'provider_auth',
    failureMessage: '401 invalid api key',
    agentProvider: 'anthropic',
    agentModel: 'claude',
};

const tool = (name: string, isError: boolean, output = 'boom') => ({ kind: 'tool', tool: { name, isError, output } });

describe('canExplainFailure', () => {
    it('accepts failed and timed-out jobs only', () => {
        expect(canExplainFailure(failed)).toBe(true);
        expect(canExplainFailure({ state: 'TIMED_OUT' })).toBe(true);
        expect(canExplainFailure({ state: 'CANCELLED' })).toBe(false);
        expect(canExplainFailure({ state: 'SUCCEEDED' })).toBe(false);
        expect(canExplainFailure({ state: 'RUNNING' })).toBe(false);
    });
});

describe('canHandOff', () => {
    it('accepts a failed job and a succeeded investigator with a summary', () => {
        expect(canHandOff(failed)).toBe(true);
        expect(canHandOff({ state: 'TIMED_OUT', role: 'issue_solver' })).toBe(true);
        expect(canHandOff({ state: 'SUCCEEDED', role: 'investigator', resultSummary: 'The migration drops the index.' })).toBe(true);
    });
    it('refuses anything with nothing to hand over', () => {
        expect(canHandOff({ state: 'SUCCEEDED', role: 'investigator', resultSummary: '   ' })).toBe(false);
        expect(canHandOff({ state: 'SUCCEEDED', role: 'issue_solver', resultSummary: 'Done' })).toBe(false);
        expect(canHandOff({ state: 'CANCELLED', role: 'investigator', resultSummary: 'Stopped' })).toBe(false);
    });
});

describe('latestToolErrors', () => {
    it('keeps only failed calls, newest first, and caps the list', () => {
        const items = [tool('read_file', false), tool('run_command', true, 'exit 1'), tool('grep', true, 'no such dir'), tool('write', false), tool('edit', true, 'denied')];
        expect(latestToolErrors(items, 2)).toEqual([
            { name: 'edit', message: 'denied' },
            { name: 'grep', message: 'no such dir' },
        ]);
    });
});

describe('failureExplanationPrompt', () => {
    it('carries the failure, the tool errors and the autopsy', () => {
        const prompt = failureExplanationPrompt(failed, {
            jobUrl: 'https://dash/jobs/abc',
            toolErrors: latestToolErrors([tool('run_command', true, 'exit 1')]),
            autopsy: { label: 'Provider auth', confidence: 0.82, suggestedAction: 'Rotate the key.', evidence: ['401 from provider'] },
        });
        expect(prompt).toContain('https://dash/jobs/abc');
        expect(prompt).toContain('acme/api');
        expect(prompt).toContain('provider_auth');
        expect(prompt).toContain('401 invalid api key');
        expect(prompt).toContain('run_command: exit 1');
        expect(prompt).toContain('Provider auth (82% confident)');
        expect(prompt).toContain('Rotate the key.');
        expect(prompt).toContain('- 401 from provider');
        expect(prompt).toContain('root cause');
    });

    it('stays useful without an autopsy or tool errors', () => {
        const prompt = failureExplanationPrompt(failed);
        expect(prompt).toContain('Failed job: 11111111-1111-4111-8111-111111111111');
        expect(prompt).not.toContain('Autopsy:');
        expect(prompt).not.toContain('Last tool errors');
        expect(prompt).toContain('If the evidence is not enough');
    });

    it('truncates a very long failure message', () => {
        const prompt = failureExplanationPrompt({ ...failed, failureMessage: 'x'.repeat(5000) });
        expect(prompt).toContain('…');
        expect(prompt.length).toBeLessThan(5000);
    });
});

describe('handoff idempotency input', () => {
    it('is stable per job and different across jobs', () => {
        expect(handoffIdempotencyKey(failed.id)).toBe(`handoff:${failed.id}`);
        expect(handoffIdempotencyKey(failed.id)).toBe(handoffIdempotencyKey(failed.id));
        expect(handoffIdempotencyKey(failed.id)).not.toBe(handoffIdempotencyKey('22222222-2222-4222-8222-222222222222'));
    });
});

describe('failureCopyText', () => {
    it('names the state, the kind, the message and the link', () => {
        expect(failureCopyText(failed, 'https://dash/jobs/abc')).toBe('FAILED · provider_auth\n401 invalid api key\nacme/api\nhttps://dash/jobs/abc');
    });
});
