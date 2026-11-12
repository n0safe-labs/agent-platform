import { BadRequestException, ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentJobsService } from './agent-jobs.service';

function createService() {
    const jobsRepository = {
        createIfAbsent: vi.fn(),
        findById: vi.fn(),
        transition: vi.fn(),
        patch: vi.fn(),
        list: vi.fn(),
    };
    const configsRepository = { findByScope: vi.fn().mockResolvedValue(null) };
    const events = { record: vi.fn().mockResolvedValue({}), history: vi.fn().mockResolvedValue([]) };
    const followUp = { queued: vi.fn(), running: vi.fn(), cancelled: vi.fn() };
    const target = { codePlugin: 'github', repository: 'acme/lib', baseBranch: null, via: 'same-platform' };
    const policies = { decide: vi.fn().mockResolvedValue({ policy: { agentProvider: 'copilot-cli', agentModel: null, jobTimeoutSeconds: 900 }, result: { ok: true }, target }) };
    const service = new AgentJobsService(
        jobsRepository as never,
        configsRepository as never,
        events as never,
        followUp as never,
        policies as never,
    );
    return { service, jobsRepository, configsRepository, events, followUp, policies };
}

const baseJob = {
    id: 'job-1',
    state: 'RUNNING',
    trigger: 'manual',
    attempts: 0,
    cleanupAttempts: 0,
    repositoryFullName: 'acme/app',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    codePlugin: 'github',
    issueNumber: 7,
};

/** What every caller of createJob must now say: where the request came from and where the code lives. */
const where = { sourcePlugin: 'github', codePlugin: 'github' };

describe('AgentJobsService', () => {
    beforeEach(() => vi.clearAllMocks());

    it('creates a job with a derived idempotency key and records the queued event', async () => {
        const { service, jobsRepository, events } = createService();
        jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'job-2' }, created: true });

        const result = await service.createJob({
            repositoryFullName: 'acme/app',
            ...where,
            issueNumber: 7,
            trigger: 'issue_label',
        });

        expect(result.created).toBe(true);
        const passed = jobsRepository.createIfAbsent.mock.calls[0][0];
        expect(passed.idempotencyKey).toBe('issue_label:github:acme/app#7');
        expect(passed.state).toBe('QUEUED');
        expect(events.record).toHaveBeenCalledWith('job-2', 'job.queued', expect.anything());
    });

    it('records where the request came from and where the code lives, and says so in the event when they differ', async () => {
        const { service, jobsRepository, events } = createService();
        jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'job-3' }, created: true });
        await service.createJob({ repositoryFullName: 'acme/app', sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', issueNumber: 12, trigger: 'mention' });
        const passed = jobsRepository.createIfAbsent.mock.calls[0][0];
        expect(passed).toMatchObject({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', repositoryFullName: 'acme/app', issueNumber: 12 });
        // The same ticket number in another platform or project must not collapse into one job.
        expect(passed.idempotencyKey).toBe('mention:jira:PROJ#12');
        expect(events.record).toHaveBeenCalledWith('job-3', 'job.queued', expect.objectContaining({ message: expect.stringContaining('PROJ#12, code in github:acme/app') }));
    });

    it('looks the policy up by the SOURCE scope', async () => {
        const { service, jobsRepository, configsRepository } = createService();
        jobsRepository.createIfAbsent.mockResolvedValue({ job: baseJob, created: true });
        await service.createJob({ repositoryFullName: 'acme/app', sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', issueNumber: 1, trigger: 'manual' });
        expect(configsRepository.findByScope).toHaveBeenCalledWith('jira', 'PROJ');
    });

    it('does not record a queued event when the job already existed', async () => {
        const { service, jobsRepository, events } = createService();
        jobsRepository.createIfAbsent.mockResolvedValue({ job: baseJob, created: false });

        const result = await service.createJob({
            repositoryFullName: 'acme/app',
            ...where,
            issueNumber: 7,
            trigger: 'issue_label',
        });

        expect(result.created).toBe(false);
        expect(events.record).not.toHaveBeenCalled();
    });

    it('honours an explicit idempotency key from the caller', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.createIfAbsent.mockResolvedValue({ job: baseJob, created: true });

        await service.createJob({
            repositoryFullName: 'acme/app',
            ...where,
            issueNumber: 7,
            trigger: 'manual',
            idempotencyKey: 'client-key-123',
        });

        expect(jobsRepository.createIfAbsent.mock.calls[0][0].idempotencyKey).toBe('client-key-123');
    });

    it('is a no-op when cancelling an already terminal job', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'SUCCEEDED' });

        const job = await service.cancel('job-1', 'too late');

        expect(job.state).toBe('SUCCEEDED');
        expect(jobsRepository.transition).not.toHaveBeenCalled();
    });

    it('cancels a running job through a compare-and-set using the state machine', async () => {
        const { service, jobsRepository, events } = createService();
        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'RUNNING' });
        jobsRepository.transition.mockResolvedValue({ ...baseJob, state: 'CANCELLED' });

        const job = await service.cancel('job-1', 'user request', 'user-9');

        expect(job.state).toBe('CANCELLED');
        const [, from, to] = jobsRepository.transition.mock.calls[0];
        expect(from).toContain('RUNNING');
        expect(from).toContain('QUEUED');
        expect(to).toBe('CANCELLED');
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.cancelled', expect.anything());
    });

    it('refuses to retry a job that is still running', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'RUNNING' });

        await expect(service.retry('job-1')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('retries a failed job by creating a new job with the retry trigger', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'FAILED' });
        jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'job-3' }, created: true });

        const { job } = await service.retry('job-1', 'user-9');

        expect(job.id).toBe('job-3');
        const createdInput = jobsRepository.createIfAbsent.mock.calls[0][0];
        expect(createdInput.trigger).toBe('retry');
        expect(createdInput.idempotencyKey).toMatch(/^retry:job-1:/);
    });

    it('retries a failed job with the provider and model from the current policy, not the failed attempt', async () => {
        const { service, jobsRepository, policies } = createService();
        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'FAILED', agentProvider: '9router', agentModel: 'free', policySnapshot: { followUp: 'off', agentModel: 'free' } });
        policies.decide.mockResolvedValue({
            policy: { agentProvider: '9router', agentModel: 'ocg/deepseek-v4.1-flash' },
            result: { ok: true },
            target: { codePlugin: 'github', repository: 'acme/app', baseBranch: 'main', via: 'same-platform' },
        });
        jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'job-4' }, created: true });

        await service.retry('job-1', 'user-9');

        const created = jobsRepository.createIfAbsent.mock.calls[0][0];
        expect(created).toMatchObject({ agentProvider: '9router', agentModel: 'ocg/deepseek-v4.1-flash' });
        expect(created.policySnapshot).toMatchObject({ agentModel: 'ocg/deepseek-v4.1-flash', followUp: 'off' });
    });

    it('retries with feedback: the note reaches the next run, on the request or on an explicit prompt', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'job-5' }, created: true });

        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'SUCCEEDED', prompt: null, triggerRequest: 'Fix the build' });
        await service.retry('job-1', 'user-9', { note: '  Use the v2 API instead.  ' });
        let created = jobsRepository.createIfAbsent.mock.calls[0][0];
        expect(created.triggerRequest).toContain('Fix the build');
        expect(created.triggerRequest).toContain('Feedback from the requester on the previous attempt');
        expect(created.triggerRequest).toContain('Use the v2 API instead.');
        expect(created.prompt).toBeNull();

        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'FAILED', prompt: 'Explicit task', triggerRequest: 'ignored' });
        await service.retry('job-1', 'user-9', { note: 'Be careful' });
        created = jobsRepository.createIfAbsent.mock.calls[1][0];
        expect(created.prompt).toMatch(/^Explicit task\n\nFeedback from the requester/);
        expect(created.prompt).toContain('Be careful');
        expect(created.triggerRequest).toBe('ignored');
    });

    it('retries without a note unchanged, and a blank note adds nothing', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'FAILED', prompt: null, triggerRequest: 'Fix the build' });
        jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'job-6' }, created: true });
        await service.retry('job-1', 'user-9', { note: '   ' });
        expect(jobsRepository.createIfAbsent.mock.calls[0][0].triggerRequest).toBe('Fix the build');
    });

    it('a one-off autonomy rides in the policy snapshot, with or without an existing snapshot', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'job-7' }, created: true });

        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'FAILED', policySnapshot: null });
        await service.retry('job-1', 'user-9', { autonomy: 'autonomous' });
        expect(jobsRepository.createIfAbsent.mock.calls[0][0].policySnapshot).toEqual({ autonomy: 'autonomous' });

        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'FAILED', policySnapshot: { followUp: 'off' } });
        await service.retry('job-1', 'user-9', { autonomy: 'interactive' });
        expect(jobsRepository.createIfAbsent.mock.calls[1][0].policySnapshot).toMatchObject({ followUp: 'off', autonomy: 'interactive' });

        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'FAILED', policySnapshot: null });
        await service.retry('job-1', 'user-9');
        expect(jobsRepository.createIfAbsent.mock.calls[2][0].policySnapshot).toBeNull();
    });

    it('throws a conflict when a compare-and-set transition loses', async () => {
        const { service, jobsRepository } = createService();
        jobsRepository.transition.mockResolvedValue(null);
        jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'RUNNING' });

        await expect(service.transition('job-1', ['QUEUED'], 'SCHEDULING')).rejects.toBeInstanceOf(
            ConflictException,
        );
    });

    describe('answer', () => {
        const waiting = { ...baseJob, state: 'WAITING_FOR_INPUT', prompt: null, triggerRequest: 'Please fix the build' };

        function setupAnswer(jobPatch: Record<string, unknown> = {}, questions = ['Which branch?', 'Which tests?']) {
            const ctx = createService();
            ctx.jobsRepository.findById.mockResolvedValue({ ...waiting, ...jobPatch });
            ctx.jobsRepository.transition.mockImplementation(async (_id, _from, to, patch) => ({
                ...waiting,
                ...jobPatch,
                ...patch,
                state: to,
            }));
            ctx.events.history.mockResolvedValue([
                { type: 'agent.questions', seq: 4, payload: { questions } },
            ]);
            return ctx;
        }

        describe('a guided form', () => {
            const form = { title: 'Migration', steps: [{ title: 'Basics', questions: [
                { id: 'mode', type: 'single', label: 'Mode', required: true, options: [{ value: 'cluster', label: 'Cluster' }, { value: 'single', label: 'Single node' }] },
                { id: 'ok', type: 'confirm', label: 'Proceed?', required: true },
            ] }] };
            const withForm = () => {
                const ctx = setupAnswer();
                ctx.events.history.mockResolvedValue([{ type: 'agent.questions', seq: 4, payload: { questions: ['Mode', 'Proceed?'], form } }]);
                return ctx;
            };

            it('validates the structured answers and gives the agent labels, not internal values', async () => {
                const { service, jobsRepository } = withForm();
                await service.answer('job-1', '', 'user-9', { mode: 'cluster', ok: true });
                const patch = jobsRepository.transition.mock.calls[0][3];
                expect(patch.triggerRequest).toContain('Answers from the requester:');
                expect(patch.triggerRequest).toContain('**Mode**\n→ Cluster');
                expect(patch.triggerRequest).toContain('**Proceed?**\n→ Approved');
                expect(patch.triggerRequest).not.toContain('Clarifications from the requester:');
            });

            it('keeps free text alongside the answers', async () => {
                const { service, jobsRepository } = withForm();
                await service.answer('job-1', 'Mind the cache.', 'u', { mode: 'single', ok: false });
                expect(jobsRepository.transition.mock.calls[0][3].triggerRequest).toContain("Also, in the requester's words:\nMind the cache.");
            });

            it('refuses invalid answers before anything changes (the browser is not trusted)', async () => {
                const { service, jobsRepository } = withForm();
                await expect(service.answer('job-1', '', 'u', { mode: 'ring', ok: true })).rejects.toThrow(/mode: Choose one of the options/);
                await expect(service.answer('job-1', '', 'u', { mode: 'cluster' })).rejects.toThrow(/ok: An answer is required/);
                expect(jobsRepository.transition).not.toHaveBeenCalled();
            });

            it('a plain text reply (a comment on the thread) still answers a form, and structured answers need a form', async () => {
                const withText = withForm();
                await withText.service.answer('job-1', 'Go with the cluster.', 'octocat');
                expect(withText.jobsRepository.transition.mock.calls[0][3].triggerRequest).toContain('Go with the cluster.');
                const plain = setupAnswer();
                await expect(plain.service.answer('job-1', '', 'u', { a: 'b' })).rejects.toThrow(/did not ask a form/);
                await expect(plain.service.answer('job-1', '   ', 'u')).rejects.toBeInstanceOf(BadRequestException);
            });
        });

        it('rejects a job that is not waiting for input', async () => {
            const { service, jobsRepository } = createService();
            jobsRepository.findById.mockResolvedValue({ ...baseJob, state: 'RUNNING' });

            await expect(service.answer('job-1', 'yes')).rejects.toBeInstanceOf(BadRequestException);
            expect(jobsRepository.transition).not.toHaveBeenCalled();
        });

        it('appends the clarification to the explicit prompt and queues a fresh attempt', async () => {
            const { service, jobsRepository, events } = setupAnswer({ prompt: 'Fix the failing test' });

            const { job } = await service.answer('job-1', 'Use the develop branch', 'user-9');

            expect(job.state).toBe('QUEUED');
            const [id, from, to, patch] = jobsRepository.transition.mock.calls[0];
            expect(id).toBe('job-1');
            expect(from).toEqual(['WAITING_FOR_INPUT']);
            expect(to).toBe('QUEUED');
            expect(patch).toMatchObject({ agentHostUrl: null, workerId: null, lastHeartbeatAt: null });
            expect(patch.prompt).toContain('Fix the failing test');
            expect(patch.prompt).toContain('Clarifications from the requester:');
            expect(patch.prompt).toContain('1. Which branch?');
            expect(patch.prompt).toContain('2. Which tests?');
            expect(patch.prompt).toContain('Use the develop branch');
            expect(patch.prompt.trimEnd().endsWith('Continue the task with this information. Do not ask again unless something material is still missing.')).toBe(true);
            expect(patch.triggerRequest).toBeUndefined();
            expect(events.record).toHaveBeenCalledWith('job-1', 'job.input_provided', expect.objectContaining({
                payload: { actor: 'user-9', answerLength: 'Use the develop branch'.length },
            }));
        });

        it('appends the clarification to triggerRequest when the job has no explicit prompt', async () => {
            const { service, jobsRepository } = setupAnswer();

            await service.answer('job-1', 'Use the develop branch');

            const patch = jobsRepository.transition.mock.calls[0][3];
            expect(patch.prompt).toBeUndefined();
            expect(patch.triggerRequest).toContain('Please fix the build');
            expect(patch.triggerRequest).toContain('Clarifications from the requester:');
            expect(patch.triggerRequest).toContain('1. Which branch?');
            expect(patch.triggerRequest).toContain('Use the develop branch');
        });

        it('tolerates a job without recorded questions', async () => {
            const ctx = setupAnswer();
            ctx.events.history.mockResolvedValue([]);

            await ctx.service.answer('job-1', 'Do it');

            expect(ctx.jobsRepository.transition.mock.calls[0][3].triggerRequest).toContain('Do it');
        });
    });

    describe('spawnSubAgent', () => {
        const parent = { ...baseJob, id: 'parent', role: 'issue_solver', baseRef: 'main', triggerActor: 'u' };
        const enabled = { createSubAgents: true, maxSubAgents: 2, scopeRepositories: ['acme/lib'] };

        function setupSpawn(config: Record<string, unknown> | null, children = 0) {
            const ctx = createService();
            ctx.jobsRepository.findById.mockResolvedValue(parent);
            ctx.configsRepository.findByScope.mockResolvedValue(config);
            (ctx.jobsRepository as Record<string, unknown>).countChildren = vi.fn().mockResolvedValue(children);
            ctx.jobsRepository.createIfAbsent.mockResolvedValue({ job: { ...baseJob, id: 'child' }, created: true });
            return ctx;
        }

        it('spawns an in-scope child with a deterministic idempotency key', async () => {
            const { service, jobsRepository } = setupSpawn(enabled, 1);
            const result = await service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'acme/lib', issueNumber: 3 });
            expect(result.spawned).toBe(true);
            const created = jobsRepository.createIfAbsent.mock.calls[0][0];
            expect(created).toMatchObject({ trigger: 'sub_agent', parentJobId: 'parent', repositoryFullName: 'acme/lib', sourcePlugin: 'github', sourceScope: 'acme/lib', codePlugin: 'github' });
            expect(created.idempotencyKey).toBe('sub:parent:2');
        });

        it('refuses when sub-agents are disabled', async () => {
            const { service, jobsRepository } = setupSpawn({ ...enabled, createSubAgents: false });
            const result = await service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'acme/app', issueNumber: 3 });
            expect(result).toMatchObject({ spawned: false, reason: expect.stringMatching(/disabled/) });
            expect(jobsRepository.createIfAbsent).not.toHaveBeenCalled();
        });

        it('refuses a repository outside the scope', async () => {
            const { service, jobsRepository } = setupSpawn(enabled);
            const result = await service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'evil/other', issueNumber: 3 });
            expect(result).toMatchObject({ spawned: false, reason: expect.stringMatching(/outside the agent scope/) });
            expect(jobsRepository.createIfAbsent).not.toHaveBeenCalled();
        });

        it('enforces maxSubAgents', async () => {
            const { service, jobsRepository } = setupSpawn(enabled, 2);
            const result = await service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'acme/app', issueNumber: 3 });
            expect(result).toMatchObject({ spawned: false, reason: expect.stringMatching(/limit \(2\)/) });
            expect(jobsRepository.createIfAbsent).not.toHaveBeenCalled();
        });

        it('judges the target by ITS repository policy', async () => {
            const { service, jobsRepository, policies } = setupSpawn(enabled, 0);
            policies.decide.mockResolvedValue({ policy: {}, result: { ok: false, code: 'disabled', reason: 'The bot is turned off here' } });
            const result = await service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'acme/lib', issueNumber: 3 });
            expect(result).toMatchObject({ spawned: false, reason: 'The bot is turned off here' });
            expect(policies.decide).toHaveBeenCalledWith({ source: 'github', scope: 'acme/lib' }, { number: 3, kind: 'issue' }, 'other', 'issue_solver');
            expect(jobsRepository.createIfAbsent).not.toHaveBeenCalled();
        });

        it('the child runs with the target policy provider, model and snapshot', async () => {
            const { service, jobsRepository, policies } = setupSpawn(enabled, 0);
            policies.decide.mockResolvedValue({ policy: { agentProvider: '9router', agentModel: 'm', jobTimeoutSeconds: 120, followUp: 'off' }, result: { ok: true }, target: { codePlugin: 'github', repository: 'acme/lib', baseBranch: null, via: 'same-platform' } });
            await service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'acme/lib', issueNumber: 3 });
            expect(jobsRepository.createIfAbsent.mock.calls[0][0]).toMatchObject({ agentProvider: '9router', agentModel: 'm', timeoutSeconds: 120, policySnapshot: { followUp: 'off' } });
        });

        it('a Jira parent stays on Jira for the follow-up item, and the child\'s code comes from the binding', async () => {
            const ctx = setupSpawn(enabled, 0);
            ctx.jobsRepository.findById.mockResolvedValue({ ...parent, sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', repositoryFullName: 'acme/app' });
            ctx.policies.decide.mockResolvedValue({ policy: { agentProvider: '9router', agentModel: null, jobTimeoutSeconds: 60 }, result: { ok: true }, target: { codePlugin: 'github', repository: 'acme/app', baseBranch: 'develop', via: 'binding' } });
            await ctx.service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'PROJ', issueNumber: 31 });
            expect(ctx.policies.decide).toHaveBeenCalledWith({ source: 'jira', scope: 'PROJ' }, expect.anything(), 'other', 'issue_solver');
            expect(ctx.jobsRepository.createIfAbsent.mock.calls[0][0]).toMatchObject({
                sourcePlugin: 'jira', sourceScope: 'PROJ', issueNumber: 31, codePlugin: 'github', repositoryFullName: 'acme/app', baseRef: 'develop',
            });
        });

        it('refuses a sub-agent whose scope has no code repository to work in', async () => {
            const ctx = setupSpawn(enabled, 0);
            ctx.policies.decide.mockResolvedValue({ policy: {}, result: { ok: false, code: 'target', reason: 'PROJ has no code repository to work in: bind it to one first' }, target: null });
            const result = await ctx.service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'acme/lib', issueNumber: 3 });
            expect(result).toMatchObject({ spawned: false, reason: expect.stringContaining('bind it to one') });
            expect(ctx.jobsRepository.createIfAbsent).not.toHaveBeenCalled();
        });

        it('a sub-agent cannot start sub-agents', async () => {
            const ctx = setupSpawn(enabled, 0);
            ctx.jobsRepository.findById.mockResolvedValue({ ...parent, parentJobId: 'grandparent' });
            const result = await ctx.service.spawnSubAgent({ parentJobId: 'parent', repositoryFullName: 'acme/lib', issueNumber: 3 });
            expect(result).toMatchObject({ spawned: false, reason: expect.stringMatching(/cannot start sub-agents/) });
            expect(ctx.jobsRepository.createIfAbsent).not.toHaveBeenCalled();
        });
    });
});
