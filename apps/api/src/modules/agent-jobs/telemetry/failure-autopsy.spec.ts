import { describe, expect, it } from 'vitest';
import { buildFailureAutopsy } from './failure-autopsy';

const job = {
    id: 'job-1',
    state: 'FAILED',
    failureKind: 'agent_host_unreachable',
    failureMessage: 'host unreachable while starting the worker',
    repositoryFullName: 'acme/shop',
    role: 'issue_solver',
    agentProvider: 'copilotcli',
    agentModel: 'gpt',
    attempts: 2,
    timeoutSeconds: 900,
    durationMs: 120_000,
};

describe('buildFailureAutopsy', () => {
    it('classifies from the failure kind and explains the confidence', () => {
        const autopsy = buildFailureAutopsy(job, [{ type: 'job.failed', level: 'error', message: 'container exited' }]);
        expect(autopsy.category).toBe('infrastructure');
        expect(autopsy.confidence).toBeGreaterThan(0.7);
        expect(autopsy.suggestedAction).toMatch(/worker host/i);
        expect(autopsy.evidence.length).toBeGreaterThan(0);
        expect(autopsy.retriable).toBe(true);
    });

    it('falls back to the message when the kind is generic', () => {
        const autopsy = buildFailureAutopsy({ ...job, failureKind: 'agent_failure', failureMessage: '401 invalid api key for the provider' });
        expect(autopsy.category).toBe('provider_auth');
        expect(autopsy.retriable).toBe(false);
    });

    it('reads the last error events when the job has no message', () => {
        const autopsy = buildFailureAutopsy(
            { ...job, failureKind: null, failureMessage: null },
            [{ type: 'agent.tool', level: 'error', message: '429 too many requests from the provider' }],
        );
        expect(autopsy.category).toBe('provider_quota');
        expect(autopsy.evidence.join(' ')).toContain('429');
    });

    it('ranks similar past failures by kind, project and shared words', () => {
        const candidates = [
            { id: 'same', createdAt: '2026-01-02', failureKind: 'agent_host_unreachable', failureMessage: 'host unreachable', repositoryFullName: 'acme/shop', role: 'issue_solver' },
            { id: 'other', createdAt: '2026-01-03', failureKind: 'timeout', failureMessage: 'timed out', repositoryFullName: 'acme/docs', role: 'code_reviewer' },
            { id: 'job-1', createdAt: '2026-01-01', failureKind: 'agent_host_unreachable', failureMessage: 'host unreachable', repositoryFullName: 'acme/shop', role: 'issue_solver' },
        ];
        const autopsy = buildFailureAutopsy(job, [], candidates);
        expect(autopsy.similar.map((entry) => entry.jobId)).toEqual(['same']);
        expect(autopsy.similar[0].score).toBeGreaterThan(2);
        expect(autopsy.similar[0].category).toBe('infrastructure');
        expect(buildFailureAutopsy({ ...job, failureKind: null, failureMessage: 'something new' }, [], candidates).category).toBe('unknown');
        expect(buildFailureAutopsy({ ...job, state: 'CANCELLED', failureKind: 'cancelled', failureMessage: 'cancelled by admin' }).retriable).toBe(true);
    });
});
