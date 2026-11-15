import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CiInvestigationService, type CiCompletedEvent } from './ci-investigation.service';

const event = (over: Partial<CiCompletedEvent> = {}): CiCompletedEvent => ({
    type: 'ci_completed',
    deliveryId: 'd-1',
    repository: 'acme/app',
    branch: 'main',
    headSha: '0123456789abcdef',
    conclusion: 'failure',
    prNumbers: [],
    url: 'https://github.com/acme/app/actions/runs/9',
    source: 'workflow_run',
    name: 'CI',
    runId: 9,
    runAttempt: 2,
    defaultBranch: 'main',
    ...over,
});

const job = (over: Record<string, unknown> = {}) => ({
    id: 'job-1',
    state: 'QUEUED',
    issueTitle: 'Investigate workflow run: CI (attempt 2)',
    createdAt: new Date(),
    ...over,
});

function createService(options: { enabled?: boolean; maxPerDay?: number; existing?: ReturnType<typeof job>[] } = {}) {
    const jobsRepository = { listAutomaticInvestigations: vi.fn().mockResolvedValue(options.existing ?? []) };
    const jobs = { createJob: vi.fn().mockResolvedValue({ job: { id: 'investigation-1' }, created: true }) };
    const settings = {
        getValue: vi.fn(async (key: string) => (key === 'ci.investigateFailures' ? (options.enabled ?? true) : (options.maxPerDay ?? 3))),
    };
    const service = new CiInvestigationService(jobsRepository as never, jobs as never, settings as never);
    return { service, jobsRepository, jobs, settings };
}

describe('CiInvestigationService', () => {
    beforeEach(() => vi.clearAllMocks());

    it('does nothing when the project setting is off', async () => {
        const { service, jobs, jobsRepository } = createService({ enabled: false });

        const outcome = await service.onCompleted(event(), 'github');

        expect(outcome.jobId).toBeUndefined();
        expect(outcome.reason).toContain('CI investigation skipped');
        expect(outcome.reason).toContain('off for this project');
        expect(jobs.createJob).not.toHaveBeenCalled();
        expect(jobsRepository.listAutomaticInvestigations).not.toHaveBeenCalled();
    });

    it.each(['success', 'cancelled'] as const)('ignores a %s conclusion', async (conclusion) => {
        const { service, jobs } = createService();
        expect((await service.onCompleted(event({ conclusion }), 'github')).reason).toContain('the checks ended as');
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('starts an investigator with the run, attempt and a dedupe key', async () => {
        const { service, jobs, settings } = createService();

        const outcome = await service.onCompleted(event(), 'github');

        expect(outcome).toEqual({ jobId: 'investigation-1', created: true });
        expect(settings.getValue).toHaveBeenCalledWith('ci.investigateFailures', 'github:acme/app');
        expect(jobs.createJob).toHaveBeenCalledWith(
            expect.objectContaining({
                repositoryFullName: 'acme/app',
                sourcePlugin: 'github',
                role: 'investigator',
                trigger: 'manual',
                triggerActor: 'ci',
                issueUrl: 'https://github.com/acme/app/actions/runs/9',
                issueTitle: 'Investigate workflow run: CI (attempt 2)',
                idempotencyKey: 'ci_investigate:acme/app:9:2',
                target: expect.objectContaining({ workflowRun: expect.objectContaining({ id: 9, attempt: 2, url: 'https://github.com/acme/app/actions/runs/9' }) }),
            }),
        );
    });

    it('returns the existing job when the same run and attempt was already investigated', async () => {
        const { service, jobs } = createService();
        jobs.createJob.mockResolvedValue({ job: { id: 'existing' }, created: false });

        expect(await service.onCompleted(event(), 'github')).toEqual({ jobId: 'existing', created: false });
        expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'ci_investigate:acme/app:9:2' }));
    });

    it('skips while a matching investigation is queued or running, including an earlier attempt of the same workflow', async () => {
        const { service, jobs } = createService({ existing: [job({ state: 'RUNNING', issueTitle: 'Investigate workflow run: CI' })] });

        const outcome = await service.onCompleted(event(), 'github');

        expect(outcome.jobId).toBeUndefined();
        expect(outcome.reason).toContain('already queued or running');
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('skips once the repository reached its daily cap', async () => {
        const { service, jobs } = createService({ existing: [job({ issueTitle: 'older 1' }), job({ id: '2', issueTitle: 'older 2' }), job({ id: '3', issueTitle: 'older 3' })], maxPerDay: 3 });

        const outcome = await service.onCompleted(event(), 'github');

        expect(outcome.jobId).toBeUndefined();
        expect(outcome.reason).toContain('already started 3 of 3 investigations today');
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('never investigates an agent branch', async () => {
        const { service, jobs } = createService();

        const outcome = await service.onCompleted(event({ branch: 'agent/issue-7/x' }), 'github');

        expect(outcome.reason).toContain('created by an agent');
        expect(jobs.createJob).not.toHaveBeenCalled();
    });
});
