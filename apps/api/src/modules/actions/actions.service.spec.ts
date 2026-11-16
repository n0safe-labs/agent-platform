import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BindingService } from '@/modules/agent-jobs/services/binding.service';
import { ActionsService } from './actions.service';

const ONBOARD = { id: 'pb-onboard', slug: 'onboard-repository', name: 'Onboard a repository', scope: 'global', enabled: true, mode: 'investigate', variables: [], targetVariable: 'repository', environmentVariable: null };
const SECURITY = { id: 'pb-security', slug: 'security-review-repository', name: 'Security review of a repository', scope: 'global', enabled: true, mode: 'investigate', variables: [], targetVariable: 'repository', environmentVariable: null };

const projectJob = (over: Record<string, unknown> = {}) => ({
    id: 'job-1',
    state: 'SUCCEEDED',
    role: 'issue_solver',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    repositoryFullName: 'acme/app',
    codePlugin: 'github',
    issueNumber: 1,
    issueTitle: 'work',
    createdAt: new Date('2026-01-20T00:00:00.000Z'),
    pullRequestUrl: null,
    ...over,
});

const scheduleView = (over: Record<string, unknown> = {}) => ({
    id: 'sch-1',
    name: 'Monthly knowledge refresh · acme/app',
    scope: 'github:acme/app',
    repository: 'acme/app',
    cron: '0 9 1 * *',
    cronText: 'At 09:00 on day 1 of the month',
    timezone: 'UTC',
    mode: 'investigate',
    target: { type: 'repository', paths: [] },
    instruction: null,
    environment: null,
    playbookId: 'pb-onboard',
    variables: { repository: 'acme/app' },
    enabled: false,
    overlap: 'skip',
    nextRunAt: null,
    lastRunAt: null,
    lastJobId: null,
    lastStatus: null,
    runCount: 0,
    createdBy: 'ana',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
});

function build() {
    const binding = { resolve: vi.fn(async () => ({ ok: true as const, target: { codePlugin: 'github', repository: 'acme/app', baseBranch: null, via: 'same-platform' as const } })) };
    const schedules = { list: vi.fn(async () => [] as ReturnType<typeof scheduleView>[]), create: vi.fn(async (input: any) => scheduleView(input)) };
    const jobs = {
        getJobOrThrow: vi.fn(async (id: string) => projectJob({ id })),
        list: vi.fn(async (params: any): Promise<{ jobs: any[]; total: number }> => (params.state === 'FAILED' ? { jobs: [], total: 0 } : { jobs: [], total: 0 })),
        retry: vi.fn(async () => ({ job: { id: 'job-retry' }, created: true })),
    };
    const knowledge = { notesOverview: vi.fn(async () => ({ total: 4 })), ensureProjectNotes: vi.fn(async () => ({ id: 'src', name: 'Project notes', kind: 'text' })), findPage: vi.fn(async () => null) };
    const playbooks = {
        getBySlug: vi.fn(async (slug: string) => (slug === 'onboard-repository' ? ONBOARD : slug === 'security-review-repository' ? SECURITY : null)),
        render: vi.fn(async () => ({ instruction: 'Onboarding instruction', missing: [] })),
        run: vi.fn(async () => ({ jobId: 'job-learn', created: true })),
    };
    const reviews = { request: vi.fn(async () => ({ job: { id: 'job-review' }, created: true })) };
    const memories = {
        list: vi.fn(async (scope: string) => (scope.startsWith('repo:') ? [{ id: 'r1', title: 'Build', body: 'bun test', author: 'agent', updatedAt: '2026-01-01' }] : [{ id: 'p1', title: 'Convention', body: 'use tabs', author: 'user', updatedAt: '2026-01-01' }, { id: 'p2', title: 'Trap', body: 'never force push', author: 'agent', updatedAt: '2026-01-01' }])),
        remove: vi.fn(async () => true),
    };
    const capabilities = { pendingJobIds: vi.fn(async () => new Set(['job-1'])) };
    const jobActions = { investigateFailure: vi.fn(async () => ({ jobId: 'job-inv', created: true })) };
    const freshness = {
        freshness: vi.fn(async (): Promise<any> => ({ project: 'github:acme/app', repository: 'acme/app', status: 'fresh', learnedSha: 'head', learnedAt: '2026-01-01T00:00:00.000Z', headSha: 'head', commitsBehind: 0, checkedAt: '2026-01-02T00:00:00.000Z' })),
        recordLearned: vi.fn(async () => undefined),
    };
    const moduleRef = { get: vi.fn((token: unknown) => (token === BindingService ? binding : schedules)) };
    const service = new ActionsService(jobs as any, knowledge as any, playbooks as any, reviews as any, memories as any, capabilities as any, jobActions as any, moduleRef as any, freshness as any);
    return { service, binding, schedules, jobs, knowledge, playbooks, reviews, memories, capabilities, jobActions, freshness };
}

describe('action availability and scope', () => {
    it('renders the registry with honest reasons for the actions that cannot run', async () => {
        const { service } = build();
        const result = await service.list({ project: 'github:acme/app' });
        expect(result.repository).toBe('acme/app');
        expect(result.actions.find((action) => action.id === 'learn_repository')).toMatchObject({ availability: 'available', why: null, requiresApproval: true });
        expect(result.actions.find((action) => action.id === 'onboard_project')).toMatchObject({ availability: 'available', why: null, requiresApproval: true });
        expect(result.actions.find((action) => action.id === 'review_pull_request')).toMatchObject({ availability: 'unavailable', why: expect.stringContaining('pull request') });
        expect(result.actions.find((action) => action.id === 'investigate_failure')?.why).toContain('failed job');
    });

    it('refuses a repository outside the project', async () => {
        const { service } = build();
        await expect(service.list({ project: 'github:acme/app', repository: 'acme/other' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses to run an unavailable action instead of guessing', async () => {
        const { service, jobActions } = build();
        await expect(service.run({ action: 'investigate_failure', project: 'github:acme/app' }, 'ana')).rejects.toBeInstanceOf(BadRequestException);
        expect(jobActions.investigateFailure).not.toHaveBeenCalled();
    });

    it('runs onboarding through the existing playbook service', async () => {
        const { service, playbooks } = build();
        const result = await service.run({ action: 'learn_repository', project: 'github:acme/app' }, 'ana');
        expect(playbooks.run).toHaveBeenCalledWith({ playbookId: 'pb-onboard', variables: { repository: 'acme/app' }, actor: 'ana' });
        expect(result).toMatchObject({ action: 'learn_repository', jobId: 'job-learn', created: true });
    });
});

describe('project onboarding', () => {
    it('starts learning, records the learned revision and creates one paused monthly schedule', async () => {
        const { service, playbooks, schedules, freshness } = build();
        const first = await service.run({ action: 'onboard_project', project: 'github:acme/app' }, 'ana');
        expect(playbooks.run).toHaveBeenCalledWith({ playbookId: 'pb-onboard', variables: { repository: 'acme/app' }, actor: 'ana' });
        expect(freshness.recordLearned).toHaveBeenCalledWith({ project: 'github:acme/app', repository: 'acme/app', codePlugin: 'github' });
        expect(schedules.create).toHaveBeenCalledTimes(1);
        expect(first).toMatchObject({ action: 'onboard_project', jobId: 'job-learn', created: true, links: { job: '/jobs/job-learn', schedule: '/schedules' } });
        expect(first.plan?.length).toBeGreaterThan(0);
    });

    it('is idempotent: a second run reuses the running job and the existing schedule', async () => {
        const { service, playbooks, schedules } = build();
        schedules.list.mockResolvedValue([scheduleView()]);
        playbooks.run.mockResolvedValue({ jobId: 'job-learn', created: false });
        const again = await service.run({ action: 'onboard_project', project: 'github:acme/app' }, 'ana');
        expect(schedules.create).not.toHaveBeenCalled();
        expect(again).toMatchObject({ action: 'onboard_project', created: false, schedule: { id: 'sch-1' } });
    });

    it('offers knowledge_freshness only while the profile is stale', async () => {
        const { service, freshness } = build();
        expect((await service.list({ project: 'github:acme/app' })).actions.find((action) => action.id === 'knowledge_freshness')).toBeUndefined();
        freshness.freshness.mockResolvedValue({ project: 'github:acme/app', repository: 'acme/app', status: 'stale', learnedSha: 'old', learnedAt: '2026-01-01T00:00:00.000Z', headSha: 'head', commitsBehind: 3, checkedAt: '2026-01-02T00:00:00.000Z' });
        const listed = await service.list({ project: 'github:acme/app' });
        expect(listed.knowledgeFreshness?.status).toBe('stale');
        expect(listed.actions.find((action) => action.id === 'knowledge_freshness')).toMatchObject({ availability: 'available', requiresApproval: true });
    });
});

describe('project health', () => {
    it('computes the rate, approvals, overdue schedules, notes and memory counts', async () => {
        const { service, jobs, schedules } = build();
        const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
        jobs.list.mockResolvedValue({
            jobs: [
                projectJob({ id: 'job-1', state: 'SUCCEEDED', createdAt: ago(1) }),
                projectJob({ id: 'job-2', state: 'FAILED', createdAt: ago(2) }),
                projectJob({ id: 'job-3', state: 'RUNNING', createdAt: ago(3) }),
            ],
            total: 3,
        });
        schedules.list.mockResolvedValue([scheduleView({ enabled: true, nextRunAt: new Date(Date.now() - 60_000).toISOString() })]);
        const health = await service.health('github:acme/app');
        expect(health).toMatchObject({ project: 'github:acme/app', repository: 'acme/app', successRate30d: 0.5, jobs30d: 2, activeJobs: 1, pendingApprovals: 1, overdueSchedules: 1, notesPages: 4 });
        expect(health.memories).toEqual({ project: 2, repository: 1, total: 3 });
        expect(health.lastJob?.id).toBe('job-1');
    });

    it('says no runs yet instead of inventing a rate', async () => {
        const { service } = build();
        const health = await service.health('github:acme/app');
        expect(health).toMatchObject({ lastJob: null, successRate30d: null, jobs30d: 0, activeJobs: 0 });
    });
});

describe('monthly learning schedule', () => {
    it('reuses the repository’s existing monthly schedule', async () => {
        const { service, schedules } = build();
        schedules.list.mockResolvedValue([scheduleView()]);
        const result = await service.monthlySchedule({ project: 'github:acme/app' }, 'ana');
        expect(result).toMatchObject({ created: false, schedule: { id: 'sch-1' } });
        expect(schedules.create).not.toHaveBeenCalled();
    });

    it('creates it paused, for the onboarding playbook and this repository', async () => {
        const { service, schedules } = build();
        const result = await service.monthlySchedule({ project: 'github:acme/app' }, 'ana');
        expect(result.created).toBe(true);
        expect(schedules.create).toHaveBeenCalledWith(
            expect.objectContaining({ scope: 'github:acme/app', repository: 'acme/app', cron: '0 9 1 * *', playbookId: 'pb-onboard', variables: { repository: 'acme/app' }, enabled: false, overlap: 'skip' }),
            'ana',
        );
    });
});
