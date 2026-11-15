import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { JobActionsService } from './job-actions.service';

const JOB_ID = '11111111-1111-1111-1111-111111111111';

const job = (over: Record<string, unknown> = {}) => ({
    id: JOB_ID,
    state: 'SUCCEEDED',
    trigger: 'issue_label',
    role: 'issue_solver',
    repositoryFullName: 'acme/app',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    codePlugin: 'github',
    issueNumber: 7,
    issueTitle: 'Checkout times out',
    resultSummary: 'The checkout now retries once. Tests pass.',
    failureKind: null,
    failureMessage: null,
    agentProvider: 'copilotcli',
    agentModel: 'gpt-5',
    branchName: null,
    pullRequestUrl: null,
    timeoutSeconds: 900,
    policySnapshot: { agentProvider: 'copilotcli' },
    ...over,
});

function build(over: Record<string, unknown> = {}) {
    const source = { id: 'source-1', scope: 'github:acme/app', name: 'Project notes', kind: 'text' };
    const jobs = {
        getJobOrThrow: vi.fn(async () => job(over)),
        createJob: vi.fn(async (input: any) => ({ job: { id: 'new-job', ...input }, created: true })),
    };
    const knowledge = {
        ensureProjectNotes: vi.fn(async () => source),
        findPage: vi.fn(async (_page: any) => null as any),
        writePage: vi.fn(async (_input: any) => ({ ok: true as const, id: 'doc-1', title: 'Checkout times out', action: 'created', asNote: false })),
    };
    const env = { get: vi.fn(() => 'http://dash.test') };
    return { service: new JobActionsService(jobs as any, knowledge as any, env as any), jobs, knowledge };
}

describe('saveReport', () => {
    it('refuses a job that did not succeed', async () => {
        const { service, knowledge } = build({ state: 'FAILED' });
        await expect(service.saveReport(JOB_ID)).rejects.toBeInstanceOf(BadRequestException);
        expect(knowledge.writePage).not.toHaveBeenCalled();
    });

    it('refuses a job with no result summary', async () => {
        const { service } = build({ resultSummary: '  ' });
        await expect(service.saveReport(JOB_ID)).rejects.toBeInstanceOf(BadRequestException);
    });

    it("writes the report into the project's Project notes, authored by the job", async () => {
        const { service, knowledge } = build();
        const result = await service.saveReport(JOB_ID);
        expect(knowledge.ensureProjectNotes).toHaveBeenCalledWith('github:acme/app');
        expect(knowledge.writePage).toHaveBeenCalledWith(expect.objectContaining({ jobId: JOB_ID, source: expect.objectContaining({ name: 'Project notes' }), mode: 'create', title: 'Checkout times out' }));
        expect(knowledge.writePage.mock.calls[0][0].body).toContain('The checkout now retries once.');
        expect(result).toEqual({ docId: 'doc-1', title: 'Checkout times out', action: 'created' });
    });

    it('appends when the title already exists, and uses the asked title', async () => {
        const { service, knowledge } = build();
        knowledge.findPage.mockResolvedValue({ id: 'doc-1' });
        await service.saveReport(JOB_ID, 'Release 2.1 report');
        expect(knowledge.writePage).toHaveBeenCalledWith(expect.objectContaining({ mode: 'append', title: 'Release 2.1 report' }));
    });
});

describe('investigateFailure', () => {
    it('refuses a job that did not fail', async () => {
        const { service, jobs } = build();
        await expect(service.investigateFailure(JOB_ID, 'ana')).rejects.toBeInstanceOf(BadRequestException);
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('creates an investigator task with the failed job context and a stable idempotency key', async () => {
        const { service, jobs } = build({ state: 'FAILED', failureKind: 'agent_failure', failureMessage: 'Container exited 1' });
        const result = await service.investigateFailure(JOB_ID, 'ana');
        const input = jobs.createJob.mock.calls[0][0];
        expect(input).toMatchObject({
            repositoryFullName: 'acme/app',
            sourcePlugin: 'github',
            issueNumber: 0,
            targetType: 'task',
            role: 'investigator',
            trigger: 'manual',
            triggerActor: 'ana',
            agentProvider: 'copilotcli',
            agentModel: 'gpt-5',
            idempotencyKey: `investigate:${JOB_ID}`,
        });
        expect(input.prompt).toContain('agent_failure');
        expect(input.prompt).toContain('Container exited 1');
        expect(input.prompt).toContain(`http://dash.test/jobs/${JOB_ID}`);
        expect(result).toEqual({ jobId: 'new-job', created: true });
    });

    it('returns the existing investigator on a repeat', async () => {
        const { service, jobs } = build({ state: 'FAILED' });
        jobs.createJob.mockResolvedValueOnce({ job: { id: 'existing' } as any, created: false });
        expect(await service.investigateFailure(JOB_ID, 'ana')).toEqual({ jobId: 'existing', created: false });
    });
});
