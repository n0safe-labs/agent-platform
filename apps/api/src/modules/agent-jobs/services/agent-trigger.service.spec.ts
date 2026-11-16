import { beforeEach, describe, expect, it, vi } from 'vitest';
import { botIdentity } from '@/plugins/github/bot';
import { parseGithubWebhook } from '@/plugins/github/webhook-parser';
import { AgentTriggerService, commandText, requestText } from './agent-trigger.service';
import { PolicyService } from '../policy/policy.service';

function createService() {
    const configsRepository = { findByScope: vi.fn() };
    const deliveries = { record: vi.fn(), attachJob: vi.fn(), settle: vi.fn().mockResolvedValue(undefined) };
    const jobs = { createJob: vi.fn(), answer: vi.fn().mockResolvedValue({}) };
    const access = { hasPending: vi.fn().mockResolvedValue(false) };
    // `apps.findCurrent` stands in for "the registered bot"; the registry mock resolves it through the real identity builder.
    const apps = { findCurrent: vi.fn().mockResolvedValue(null) };
    const platformEvents = { emit: vi.fn() };
    const projectPolicies = { list: vi.fn().mockResolvedValue([]) };
    const jobsRepository = { countCreatedSince: vi.fn().mockResolvedValue(0), latestForItem: vi.fn().mockResolvedValue(null), findByIdempotencyKey: vi.fn().mockResolvedValue(null), list: vi.fn().mockResolvedValue({ jobs: [], total: 0 }) };
    const projectsOfItem = vi.fn().mockResolvedValue([]);
    const issueRevision = vi.fn().mockResolvedValue({ updatedAt: '2026-01-01T00:00:00Z', author: 'octocat', isPullRequest: false });
    const setItemAssignee = vi.fn().mockResolvedValue(undefined);
    const plugin = { getBot: async () => { const app = await apps.findCurrent(); return app ? botIdentity(app) : null; }, operations: { issueRevision, setItemAssignee } };
    // Bots of platforms other than GitHub (a test registers one to simulate, say, Jira).
    const otherBots: Record<string, unknown> = {};
    const pluginFor = (id: string) => (id === 'github' ? plugin : { getBot: async () => otherBots[id] ?? null });
    const registry = {
        get: (_id: string): unknown => ({}),
        isEnabled: async () => true,
        resolveProviderId: (id: string) => id,
        platform: async (id: string) => ({ plugin: pluginFor(id), ctx: {} }),
        workSource: async (id: string) => ({ plugin: pluginFor(id), facet: { projectsOfItem, gateway: { getIssue: async () => null } }, ctx: {} }),
    };
    // Where the code lives: by default the platform's own repository (a GitHub repo is its own code), unless a test binds it elsewhere.
    const bindings = { resolve: vi.fn(async (source: string, scope: string) => ({ ok: true, target: { codePlugin: source, repository: scope, baseBranch: null, via: 'same-platform' } })) };
    const rules = { list: vi.fn().mockResolvedValue([]) };
    const policies = new PolicyService(configsRepository as never, projectPolicies as never, jobsRepository as never, registry as never, bindings as never, rules as never);
    const followUp = { refused: vi.fn() };
    const settings = { getValue: vi.fn(async (key: string): Promise<unknown> => (key === 'github.autoTriage' ? false : key === 'github.autoTriageMaxPerDay' ? 10 : [])) };
    const raw = new AgentTriggerService(configsRepository as never, deliveries as never, jobs as never, registry as never, platformEvents as never, policies, followUp as never, jobsRepository as never, access as never, undefined, undefined, undefined, undefined, settings as never);
    // Tests speak in GitHub payloads; the plugin's parser turns them into the events the service really receives.
    const service = {
        handleDelivery: async (input: { deliveryId: string; event: string; payload: Record<string, unknown>; source?: string }) => {
            const [event] = parseGithubWebhook({ event: input.event, deliveryId: input.deliveryId, payload: input.payload, botLogins: [] });
            return await raw.handleHostEvent(event, input.source ?? 'github');
        },
        handleHostEvent: (event: Parameters<typeof raw.handleHostEvent>[0], source = 'github') => raw.handleHostEvent(event, source),
    };
    return { service, access, configsRepository, deliveries, jobs, apps, platformEvents, projectPolicies, jobsRepository, projectsOfItem, followUp, bindings, rules, otherBots, registry, settings, issueRevision, setItemAssignee };
}

const config = {
    enabled: true,
    triggerLabel: 'agent-ready',
    triggerOnIssueOpened: false,
    commentCommand: '/agent run',
    allowedActors: [],
    baseBranch: 'main',
    agentProvider: 'copilot',
    roles: ['issue_solver', 'code_reviewer', 'issue_triage'],
};

const labeledPayload = {
    action: 'labeled',
    repository: { full_name: 'acme/app' },
    issue: { number: 7, title: 'Fix bug', html_url: 'https://github.com/acme/app/issues/7' },
    label: { name: 'agent-ready' },
    sender: { login: 'octocat' },
};

describe('AgentTriggerService', () => {
    beforeEach(() => vi.clearAllMocks());

    it('ignores a duplicate delivery without creating a job', async () => {
        const { service, deliveries, jobs } = createService();
        deliveries.record.mockResolvedValue(false);

        const outcome = await service.handleDelivery({ deliveryId: 'd-1', event: 'issues', payload: labeledPayload });

        expect(outcome).toMatchObject({ status: 'ignored', reason: 'duplicate delivery' });
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('creates exactly one job for a matching delivery', async () => {
        const { service, configsRepository, deliveries, jobs } = createService();
        deliveries.record.mockResolvedValue(true);
        configsRepository.findByScope.mockResolvedValue(config);
        jobs.createJob.mockResolvedValue({ job: { id: 'job-1' }, created: true });

        const outcome = await service.handleDelivery({ deliveryId: 'd-1', event: 'issues', payload: labeledPayload });

        expect(outcome).toMatchObject({ status: 'created', jobId: 'job-1', duplicate: false });
        expect(jobs.createJob).toHaveBeenCalledWith(
            expect.objectContaining({
                repositoryFullName: 'acme/app',
                issueNumber: 7,
                trigger: 'issue_label',
                idempotencyKey: 'delivery:d-1',
            }),
        );
        expect(deliveries.attachJob).toHaveBeenCalledWith('d-1', 'job-1');
        // The ledger says which platform delivered it and what happened: this is what the dashboard shows.
        expect(deliveries.record).toHaveBeenCalledWith(expect.objectContaining({ deliveryId: 'd-1', sourcePlugin: 'github' }));
        expect(deliveries.settle).toHaveBeenCalledWith('d-1', 'created', null, 'job-1');
    });

    it('ignores deliveries for unconfigured repositories (safe default)', async () => {
        const { service, configsRepository, deliveries, jobs } = createService();
        deliveries.record.mockResolvedValue(true);
        configsRepository.findByScope.mockResolvedValue(null);

        const outcome = await service.handleDelivery({ deliveryId: 'd-2', event: 'issues', payload: labeledPayload });

        expect(outcome).toMatchObject({ status: 'ignored' });
        expect(jobs.createJob).not.toHaveBeenCalled();
        // A silence is explained in the ledger, not left to guessing.
        expect(deliveries.settle).toHaveBeenCalledWith('d-2', 'ignored', expect.any(String), null);
    });

    it('records a delivery that fails mid-pipeline instead of leaving it unresolved', async () => {
        const { service, configsRepository, deliveries, jobs } = createService();
        deliveries.record.mockResolvedValue(true);
        configsRepository.findByScope.mockRejectedValue(new Error('database is down'));

        await expect(service.handleDelivery({ deliveryId: 'd-3', event: 'issues', payload: labeledPayload })).rejects.toThrow(
            'database is down',
        );

        expect(jobs.createJob).not.toHaveBeenCalled();
        expect(deliveries.settle).toHaveBeenCalledWith('d-3', 'rejected', expect.stringContaining('database is down'), null);
    });

    it('ignores events without repository/issue context', async () => {
        const { service, deliveries } = createService();
        deliveries.record.mockResolvedValue(true);

        const outcome = await service.handleDelivery({
            deliveryId: 'd-3',
            event: 'push',
            payload: { repository: { full_name: 'acme/app' } },
        });

        expect(outcome).toMatchObject({ status: 'ignored' });
    });

    describe('real GitHub payload shapes', () => {
        const mentionConfig = { ...config, mentionHandles: ['@my-agent'], allowedActors: [] };
        const deliver = async (event: string, payload: Record<string, unknown>, cfg: Record<string, unknown> = mentionConfig) => {
            const ctx = createService();
            ctx.deliveries.record.mockResolvedValue(true);
            ctx.configsRepository.findByScope.mockResolvedValue(cfg);
            ctx.jobs.createJob.mockResolvedValue({ job: { id: 'job-1' }, created: true });
            const outcome = await ctx.service.handleDelivery({ deliveryId: 'd-9', event, payload });
            return { ...ctx, outcome };
        };
        const comment = (over: Record<string, unknown> = {}) => ({
            action: 'created',
            repository: { full_name: 'acme/app' },
            issue: { number: 7, title: 'T', ...(over.issue as object) },
            comment: { body: 'hey @my-agent please look', author_association: 'MEMBER' },
            sender: { login: 'octocat', type: 'User' },
        });

        describe('a reply while the agent waits for an answer', () => {
            const waiting = async (hasPending = false, cfg: Record<string, unknown> = mentionConfig, payload: Record<string, unknown> = comment()) => {
                const ctx = createService();
                ctx.deliveries.record.mockResolvedValue(true);
                ctx.configsRepository.findByScope.mockResolvedValue(cfg);
                ctx.jobsRepository.latestForItem.mockResolvedValue({ id: 'job-w', state: 'WAITING_FOR_INPUT', role: 'issue_solver', createdAt: new Date() });
                ctx.access.hasPending.mockResolvedValue(hasPending);
                const outcome = await ctx.service.handleDelivery({ deliveryId: 'd-w', event: 'issue_comment', payload });
                return { ...ctx, outcome };
            };

            it('answers THAT job (same job, no new one), with the person\'s words, even without a mention', async () => {
                const { jobs, outcome } = await waiting(false, mentionConfig, { ...comment(), comment: { body: 'Use the staging database.', author_association: 'MEMBER' } });
                expect(outcome).toEqual({ status: 'answered', jobId: 'job-w' });
                expect(jobs.answer).toHaveBeenCalledWith('job-w', 'Use the staging database.', 'octocat');
                expect(jobs.createJob).not.toHaveBeenCalled();
            });

            it('strips the bot handle from the answer when the person tagged it', async () => {
                const { jobs } = await waiting();
                expect(jobs.answer).toHaveBeenCalledWith('job-w', 'hey please look', 'octocat');
            });

            it('does not resume a job that waits for an administrator\'s access decision', async () => {
                const { jobs, outcome } = await waiting(true);
                expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringMatching(/administrator/) });
                expect(jobs.answer).not.toHaveBeenCalled();
            });

            it('ignores people the policy does not allow (stranger on a public thread)', async () => {
                const { jobs } = await waiting(false, { ...mentionConfig, allowedActors: ['someone-else'] });
                expect(jobs.answer).not.toHaveBeenCalled();
            });

            it('treats a lost race (the job was answered elsewhere meanwhile) as an ordinary comment', async () => {
                const ctx = createService();
                ctx.deliveries.record.mockResolvedValue(true);
                ctx.configsRepository.findByScope.mockResolvedValue(mentionConfig);
                ctx.jobsRepository.latestForItem.mockResolvedValue({ id: 'job-w', state: 'WAITING_FOR_INPUT', role: 'issue_solver', createdAt: new Date() });
                ctx.jobs.answer.mockRejectedValue(new Error('Job state changed while answering'));
                ctx.jobs.createJob.mockResolvedValue({ job: { id: 'job-new' }, created: true });
                const outcome = await ctx.service.handleDelivery({ deliveryId: 'd-w', event: 'issue_comment', payload: comment() });
                expect(outcome).toMatchObject({ status: 'created' });
            });
        });

        it('mention in an ISSUE comment runs the issue_solver', async () => {
            const { jobs, outcome } = await deliver('issue_comment', comment());
            expect(outcome).toMatchObject({ status: 'created', role: 'issue_solver' });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ targetType: 'issue', trigger: 'mention' }));
        });

        it('mention in a PULL REQUEST comment (issue_comment + issue.pull_request) runs the code_reviewer', async () => {
            const { jobs, outcome } = await deliver('issue_comment', comment({ issue: { pull_request: { url: 'x' } } }));
            expect(outcome).toMatchObject({ status: 'created', role: 'code_reviewer' });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ targetType: 'pull_request', baseRef: null }));
        });

        it('ignores events authored by a bot (no self-trigger loops)', async () => {
            for (const sender of [{ login: 'my-agent[bot]', type: 'Bot' }, { login: 'x[bot]' }, { login: 'ci', type: 'Bot' }]) {
                const { jobs, outcome } = await deliver('issue_comment', { ...comment(), sender });
                expect(outcome).toMatchObject({ status: 'ignored', reason: 'event authored by a bot' });
                expect(jobs.createJob).not.toHaveBeenCalled();
            }
        });

        it('rejects an unauthorized actor (not OWNER/MEMBER/COLLABORATOR and not allowlisted)', async () => {
            const payload = comment();
            (payload.comment as Record<string, unknown>).author_association = 'NONE';
            const { jobs, outcome } = await deliver('issue_comment', payload);
            expect(outcome).toMatchObject({ status: 'rejected' });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('accepts an allowlisted actor regardless of association', async () => {
            const payload = comment();
            (payload.comment as Record<string, unknown>).author_association = 'NONE';
            const { outcome } = await deliver('issue_comment', payload, { ...mentionConfig, allowedActors: ['octocat'] });
            expect(outcome).toMatchObject({ status: 'created' });
        });

        it('trigger label creates an issue_solver job', async () => {
            const { outcome } = await deliver('issues', labeledPayload);
            expect(outcome).toMatchObject({ status: 'created', role: 'issue_solver' });
        });

        it('what follows the agent command reaches the job as the person\'s request', async () => {
            const { jobs } = await deliver('issue_comment', {
                ...comment({}),
                comment: { body: '/agent run fix the flaky login test', author_association: 'MEMBER' },
            }, { ...config, mentionHandles: [] });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'issue_comment', triggerRequest: 'fix the flaky login test' }));
        });

        it('a bare command carries no request', async () => {
            const { jobs } = await deliver('issue_comment', {
                ...comment({}),
                comment: { body: '/agent run', author_association: 'MEMBER' },
            }, { ...config, mentionHandles: [] });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ triggerRequest: null }));
        });
    });

    describe('the registered bot drives handles, labels and assignment', () => {
        const botApp = { slug: 'atlas', name: 'Atlas', appId: '1', ownerLogin: 'o', assigneeLogin: 'atlas-helper', assigneeGithubId: 555 };
        const deliver = async (event: string, payload: Record<string, unknown>, cfg: Record<string, unknown> = config) => {
            const ctx = createService();
            ctx.deliveries.record.mockResolvedValue(true);
            ctx.configsRepository.findByScope.mockResolvedValue(cfg);
            ctx.apps.findCurrent.mockResolvedValue(botApp);
            ctx.jobs.createJob.mockResolvedValue({ job: { id: 'job-1' }, created: true });
            const outcome = await ctx.service.handleDelivery({ deliveryId: 'd-b', event, payload });
            return { ...ctx, outcome };
        };
        const base = { repository: { full_name: 'acme/app' }, sender: { login: 'alice', type: 'User' } };

        it('reacts to @<bot slug> without any per-repository mention setting', async () => {
            const { outcome } = await deliver('issue_comment', {
                ...base, action: 'created', issue: { number: 1, title: 't' },
                comment: { body: 'hey @atlas please look', author_association: 'MEMBER' },
            }, { ...config, mentionHandles: [] });
            expect(outcome).toMatchObject({ status: 'created', role: 'issue_solver' });
        });

        it('ignores the old generic handle once a bot exists', async () => {
            const { outcome } = await deliver('issue_comment', {
                ...base, action: 'created', issue: { number: 1 },
                comment: { body: 'hey @my-agent', author_association: 'MEMBER' },
            }, { ...config, mentionHandles: ['@my-agent'] });
            expect(outcome.status).toBe('ignored');
        });

        it('the bot label (named after the bot) hands an issue over; "<bot>-review" triages', async () => {
            const solve = await deliver('issues', { ...base, action: 'labeled', issue: { number: 2 }, label: { name: 'atlas' } });
            expect(solve.outcome).toMatchObject({ status: 'created', role: 'issue_solver' });
            const triage = await deliver('issues', { ...base, action: 'labeled', issue: { number: 2 }, label: { name: 'atlas-review' } });
            expect(triage.outcome).toMatchObject({ status: 'created', role: 'issue_triage' });
            const other = await deliver('issues', { ...base, action: 'labeled', issue: { number: 2 }, label: { name: 'agent-ready' } });
            expect(other.outcome.status).toBe('ignored');
        });

        it('assigning an issue to the linked machine user triggers the bot', async () => {
            const { outcome, jobs } = await deliver('issues', { ...base, action: 'assigned', issue: { number: 3, title: 'x' }, assignee: { id: 555, login: 'atlas-helper' } });
            expect(outcome).toMatchObject({ status: 'created', role: 'issue_solver' });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'assigned', issueNumber: 3 }));
        });

        it('assigning a pull request to the machine user starts a review', async () => {
            const { outcome } = await deliver('pull_request', { ...base, action: 'assigned', pull_request: { number: 9, title: 'p' }, assignee: { id: 555, login: 'atlas-helper' } });
            expect(outcome).toMatchObject({ status: 'created', role: 'code_reviewer' });
        });

        it('ignores assignment to anyone else, and any assignment when no machine user is linked', async () => {
            const someone = await deliver('issues', { ...base, action: 'assigned', issue: { number: 3 }, assignee: { id: 1, login: 'bob' } });
            expect(someone.outcome.status).toBe('ignored');
            const ctx = createService();
            ctx.deliveries.record.mockResolvedValue(true);
            ctx.configsRepository.findByScope.mockResolvedValue(config);
            ctx.apps.findCurrent.mockResolvedValue({ ...botApp, assigneeLogin: null, assigneeGithubId: null });
            const none = await ctx.service.handleDelivery({ deliveryId: 'd-n', event: 'issues', payload: { ...base, action: 'assigned', issue: { number: 3 }, assignee: { id: 555 } } });
            expect(none.status).toBe('ignored');
            expect(ctx.jobs.createJob).not.toHaveBeenCalled();
        });

        it('does not act on repositories without an enabled policy even when assigned', async () => {
            const { outcome, jobs } = await deliver('issues', { ...base, action: 'assigned', issue: { number: 3 }, assignee: { id: 555 } }, { ...config, enabled: false });
            expect(outcome.status).toBe('ignored');
            expect(jobs.createJob).not.toHaveBeenCalled();
        });
    });

    describe('policy', () => {
        const labeledWith = (labels: string[]) => ({ ...labeledPayload, issue: { ...labeledPayload.issue, labels: labels.map((name) => ({ name })) } });
        const setup = async (configPatch: Record<string, unknown> = {}) => {
            const ctx = createService();
            ctx.deliveries.record.mockResolvedValue(true);
            ctx.configsRepository.findByScope.mockResolvedValue({ ...config, roles: ['issue_solver'], ...configPatch });
            ctx.jobs.createJob.mockResolvedValue({ job: { id: 'job-1' }, created: true });
            return ctx;
        };

        it('refuses an item carrying a blocked label', async () => {
            const { service, jobs } = await setup({ blockLabels: ['wip'] });
            const outcome = await service.handleDelivery({ deliveryId: 'p-1', event: 'issues', payload: labeledWith(['agent-ready', 'WIP']) });
            expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('wip') });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('requires one of the required labels', async () => {
            const { service, jobs } = await setup({ requireLabels: ['backend'] });
            expect(await service.handleDelivery({ deliveryId: 'p-2', event: 'issues', payload: labeledWith(['agent-ready']) })).toMatchObject({ status: 'ignored' });
            expect(jobs.createJob).not.toHaveBeenCalled();
            expect(await service.handleDelivery({ deliveryId: 'p-3', event: 'issues', payload: labeledWith(['agent-ready', 'backend']) })).toMatchObject({ status: 'created' });
        });

        it('honours a disabled trigger', async () => {
            const { service, jobs } = await setup({ allowLabel: false });
            expect(await service.handleDelivery({ deliveryId: 'p-4', event: 'issues', payload: labeledPayload })).toMatchObject({ status: 'ignored' });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('honours the allowed kinds', async () => {
            const { service, jobs } = await setup({ targetKinds: ['pull_request'] });
            expect(await service.handleDelivery({ deliveryId: 'p-5', event: 'issues', payload: labeledPayload })).toMatchObject({ status: 'ignored' });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('records the provider, model and the policy that allowed the job', async () => {
            const { service, jobs } = await setup({ agentProvider: '9router', agentModel: 'combo-fast', createIssues: true, createSubAgents: true, maxSubAgents: 3 });
            await service.handleDelivery({ deliveryId: 'p-6', event: 'issues', payload: labeledPayload });
            expect(jobs.createJob).toHaveBeenCalledWith(
                expect.objectContaining({ agentProvider: '9router', agentModel: 'combo-fast', policySnapshot: expect.objectContaining({ createSubAgents: true, maxSubAgents: 3 }) }),
            );
        });

        it('applies the policy of the projects the item belongs to', async () => {
            const { service, jobs, projectPolicies, projectsOfItem } = await setup();
            projectPolicies.list.mockResolvedValue([
                { projectId: 'P1', title: 'Roadmap', enabled: true, overrides: { agentProvider: 'codex-cli', createIssues: false } },
                { projectId: 'P2', title: 'Frozen', enabled: false, overrides: {} },
            ]);
            projectsOfItem.mockResolvedValue([{ id: 'P1', title: 'Roadmap' }]);
            await service.handleDelivery({ deliveryId: 'p-7', event: 'issues', payload: labeledPayload });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ agentProvider: 'codex-cli' }));

            jobs.createJob.mockClear();
            projectsOfItem.mockResolvedValue([{ id: 'P2', title: 'Frozen' }]);
            const outcome = await service.handleDelivery({ deliveryId: 'p-8', event: 'issues', payload: labeledPayload });
            expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('Frozen') });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('fails closed when project membership cannot be read', async () => {
            const { service, jobs, projectPolicies, projectsOfItem } = await setup();
            projectPolicies.list.mockResolvedValue([{ projectId: 'P1', title: 'Roadmap', enabled: true, overrides: {} }]);
            projectsOfItem.mockRejectedValue(new Error('graphql down'));
            const outcome = await service.handleDelivery({ deliveryId: 'p-9', event: 'issues', payload: labeledPayload });
            expect(outcome).toMatchObject({ status: 'ignored' });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('tells the person why when an explicit request is refused', async () => {
            const { service, followUp } = await setup({ blockLabels: ['wip'], followUp: 'status' });
            await service.handleDelivery({ deliveryId: 'f-1', event: 'issues', payload: labeledWith(['agent-ready', 'wip']) });
            expect(followUp.refused).toHaveBeenCalledWith(expect.objectContaining({ source: 'github', scope: 'acme/app', number: 7 }), expect.stringContaining('wip'), 'status');
        });

        it('stays quiet about events nobody asked for', async () => {
            const { service, followUp } = await setup({ blockLabels: ['wip'] });
            await service.handleDelivery({ deliveryId: 'f-2', event: 'issues', payload: { ...labeledWith(['wip']), label: { name: 'unrelated' } } });
            expect(followUp.refused).not.toHaveBeenCalled();
        });

        it('stops at the daily limit', async () => {
            const { service, jobs, jobsRepository } = await setup({ dailyJobLimit: 2 });
            jobsRepository.countCreatedSince.mockResolvedValue(2);
            const outcome = await service.handleDelivery({ deliveryId: 'p-10', event: 'issues', payload: labeledPayload });
            expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('daily limit') });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('stops at the monthly limit', async () => {
            const { service, jobs, jobsRepository } = await setup({ monthlyJobLimit: 3 });
            jobsRepository.countCreatedSince.mockResolvedValue(3);
            const outcome = await service.handleDelivery({ deliveryId: 'p-11', event: 'issues', payload: labeledPayload });
            expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('monthly limit') });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });

        it('refuses a provider outside the allow-list and a model outside it', async () => {
            const a = await setup({ agentProvider: 'copilotcli', allowedProviders: ['9router'] });
            expect(await a.service.handleDelivery({ deliveryId: 'p-12', event: 'issues', payload: labeledPayload })).toMatchObject({ status: 'ignored', reason: expect.stringContaining('does not allow the AI provider') });
            expect(a.jobs.createJob).not.toHaveBeenCalled();
            const b = await setup({ agentProvider: '9router', agentModel: 'gpt-x', allowedModels: ['cheap'] });
            expect(await b.service.handleDelivery({ deliveryId: 'p-13', event: 'issues', payload: labeledPayload })).toMatchObject({ status: 'ignored', reason: expect.stringContaining('does not allow the model') });
            const c = await setup({ agentProvider: '9router', agentModel: 'cheap', allowedProviders: ['9router'], allowedModels: ['cheap'] });
            expect(await c.service.handleDelivery({ deliveryId: 'p-14', event: 'issues', payload: labeledPayload })).toMatchObject({ status: 'created' });
        });
    });

    describe('replies on a thread the bot already worked on', () => {
        const reply = (overrides: Record<string, unknown> = {}) => ({
            action: 'created',
            repository: { full_name: 'acme/app' },
            issue: { number: 7, title: 'Fix bug', html_url: 'https://github.com/acme/app/issues/7' },
            comment: { id: 55, body: 'thanks, now also handle empty input', author_association: 'MEMBER' },
            sender: { login: 'octocat' },
            ...overrides,
        });
        const setup = async (configPatch: Record<string, unknown> = {}, latest: Record<string, unknown> | null = { role: 'issue_solver', state: 'SUCCEEDED', createdAt: new Date() }) => {
            const ctx = createService();
            ctx.deliveries.record.mockResolvedValue(true);
            ctx.configsRepository.findByScope.mockResolvedValue({ ...config, roles: ['issue_solver'], followReplies: true, ...configPatch });
            ctx.jobs.createJob.mockResolvedValue({ job: { id: 'job-1' }, created: true });
            ctx.jobsRepository.latestForItem.mockResolvedValue(latest);
            return ctx;
        };

        it('continues the work when the policy follows replies, passing the person\'s words', async () => {
            const { service, jobs } = await setup();
            expect(await service.handleDelivery({ deliveryId: 'r-1', event: 'issue_comment', payload: reply() })).toMatchObject({ status: 'created', role: 'issue_solver' });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ triggerRequest: 'thanks, now also handle empty input', triggerCommentId: 55 }));
        });
        it('does nothing when the policy does not follow replies (the default)', async () => {
            const { service, jobs } = await setup({ followReplies: false });
            expect(await service.handleDelivery({ deliveryId: 'r-2', event: 'issue_comment', payload: reply() })).toMatchObject({ status: 'ignored' });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });
        it('does not need the mention trigger enabled: followReplies is the switch', async () => {
            const { service, jobs } = await setup({ followReplies: true, allowMention: false });
            expect(await service.handleDelivery({ deliveryId: 'r-2b', event: 'issue_comment', payload: reply() })).toMatchObject({ status: 'created' });
            expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ triggerRequest: 'thanks, now also handle empty input' }));
        });
        it('ignores threads the bot never worked on, busy threads and old threads', async () => {
            for (const [id, latest] of [
                ['r-3', null],
                ['r-4', { role: 'issue_solver', state: 'RUNNING', createdAt: new Date() }],
                ['r-5', { role: 'issue_solver', state: 'SUCCEEDED', createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000) }],
            ] as const) {
                const { service, jobs } = await setup({}, latest);
                expect(await service.handleDelivery({ deliveryId: id, event: 'issue_comment', payload: reply() })).toMatchObject({ status: 'ignored' });
                expect(jobs.createJob).not.toHaveBeenCalled();
            }
        });
        it('ignores people who are not authorized', async () => {
            const { service, jobs } = await setup();
            const payload = reply({ comment: { id: 56, body: 'do more', author_association: 'NONE' } });
            expect(await service.handleDelivery({ deliveryId: 'r-6', event: 'issue_comment', payload })).toMatchObject({ status: 'ignored' });
            expect(jobs.createJob).not.toHaveBeenCalled();
        });
        it('stays quiet when the policy refuses (no refusal comment for a plain reply)', async () => {
            const { service, jobs, followUp } = await setup({ blockLabels: ['wip'] });
            const payload = reply({ issue: { number: 7, title: 't', labels: [{ name: 'wip' }] } });
            expect(await service.handleDelivery({ deliveryId: 'r-7', event: 'issue_comment', payload })).toMatchObject({ status: 'ignored' });
            expect(jobs.createJob).not.toHaveBeenCalled();
            expect(followUp.refused).not.toHaveBeenCalled();
        });
    });
});

describe('chained platforms: a ticket on one platform, the code on another', () => {
    const jiraBot = {
        name: 'Atlas', slug: 'atlas', handle: '@atlas', mentionHandles: ['@atlas'], triggerLabel: 'atlas', triageLabel: 'atlas-review',
        botLogin: 'atlas', avatarUrl: '', ownerLogin: null, assignee: { login: 'Atlas', id: 'acc-bot' }, speaksAs: 'app', speakerLogin: 'atlas',
    };
    const ticketEvent = (over: Record<string, unknown> = {}, trigger: Record<string, unknown> = {}) => ({
        type: 'work' as const,
        deliveryId: 'jira:d-1',
        work: { scope: 'PROJ', number: 12, targetType: 'issue' as const, title: 'Login is slow', url: 'https://acme.atlassian.net/browse/PROJ-12', commentId: 5, labels: [], ...over },
        trigger: { event: 'issue_comment', action: 'created', actor: 'alice', commentBody: '@atlas please make this faster', targetType: 'issue' as const, authorAssociation: 'MEMBER', ...trigger },
    });
    const bound = { ok: true, target: { codePlugin: 'github', repository: 'acme/app', baseBranch: 'develop', via: 'binding' } };

    async function setup(configPatch: Record<string, unknown> = {}) {
        const ctx = createService();
        ctx.otherBots.jira = jiraBot;
        ctx.deliveries.record.mockResolvedValue(true);
        ctx.configsRepository.findByScope.mockResolvedValue({ ...config, roles: ['issue_solver'], ...configPatch });
        ctx.jobs.createJob.mockResolvedValue({ job: { id: 'job-1' }, created: true });
        ctx.bindings.resolve.mockResolvedValue(bound as never);
        return ctx;
    }

    it('a Jira mention becomes a job whose CODE is on GitHub and whose answers go back to Jira', async () => {
        const { service, jobs, configsRepository, bindings } = await setup();
        const outcome = await service.handleHostEvent(ticketEvent(), 'jira');
        expect(outcome).toMatchObject({ status: 'created' });
        // Policy and binding are looked up by the SOURCE scope on the SOURCE platform.
        expect(configsRepository.findByScope).toHaveBeenCalledWith('jira', 'PROJ');
        expect(bindings.resolve).toHaveBeenCalledWith('jira', 'PROJ');
        expect(jobs.createJob).toHaveBeenCalledWith(
            expect.objectContaining({
                sourcePlugin: 'jira',
                sourceScope: 'PROJ',
                issueNumber: 12,
                codePlugin: 'github',
                repositoryFullName: 'acme/app',
                baseRef: 'develop',
                triggerRequest: 'please make this faster',
                triggerCommentId: 5,
            }),
        );
    });

    it('uses the bot of the platform the event arrived on, not the primary one', async () => {
        const { service, jobs } = await setup();
        // "@atlas" is Jira's bot; GitHub has no bot registered in this test, so only the Jira handle can match.
        expect(await service.handleHostEvent(ticketEvent(), 'jira')).toMatchObject({ status: 'created' });
        expect(await service.handleHostEvent(ticketEvent({}, { commentBody: '@nobody hi' }), 'jira')).toMatchObject({ status: 'ignored' });
        expect(jobs.createJob).toHaveBeenCalledTimes(1);
    });

    it('assigning the ticket to the bot account (a string id on Jira) hands it over', async () => {
        const { service, jobs } = await setup();
        const event = ticketEvent({}, { event: 'issues', action: 'assigned', commentBody: undefined, assigneeId: 'acc-bot' });
        expect(await service.handleHostEvent({ ...event, deliveryId: 'jira:d-2' }, 'jira')).toMatchObject({ status: 'created' });
        expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'assigned', sourcePlugin: 'jira' }));
        jobs.createJob.mockClear();
        const other = ticketEvent({}, { event: 'issues', action: 'assigned', commentBody: undefined, assigneeId: 'someone-else' });
        expect(await service.handleHostEvent({ ...other, deliveryId: 'jira:d-3' }, 'jira')).toMatchObject({ status: 'ignored' });
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('a scope with no code repository is refused with a reason, and the person is told where they asked', async () => {
        const { service, jobs, bindings, followUp } = await setup();
        bindings.resolve.mockResolvedValue({ ok: false, reason: 'PROJ has no code repository to work in: bind it to one first' } as never);
        const outcome = await service.handleHostEvent(ticketEvent(), 'jira');
        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('bind it to one') });
        expect(jobs.createJob).not.toHaveBeenCalled();
        expect(followUp.refused).toHaveBeenCalledWith(expect.objectContaining({ source: 'jira', scope: 'PROJ', number: 12, commentId: 5 }), expect.stringContaining('bind it to one'), 'status');
    });

    it('AI routing: "repo deployer on github uses 9router"', async () => {
        const { service, jobs, rules, bindings } = await setup();
        // GitHub is a code host too: a GitHub repository is its own code repository, so no binding is involved.
        bindings.resolve.mockImplementation(async (source: string, scope: string) => ({ ok: true, target: { codePlugin: source, repository: scope, baseBranch: null, via: 'same-platform' } }) as never);
        rules.list.mockResolvedValue([
            { id: 'r1', position: 0, name: 'deployer on 9router', enabled: true, sourcePlugin: 'github', scopePattern: null, codePlugin: null, repositoryPattern: 'acme/deployer', roles: [], kinds: [], labels: [], agentProvider: '9router', agentModel: 'combo-fast' },
        ]);
        // A GitHub issue in acme/deployer: routed to 9router with its model, and the audit trail says which rule decided.
        const deployer = { ...labeledPayload, repository: { full_name: 'acme/deployer' } };
        expect(await service.handleDelivery({ deliveryId: 'rt-1', event: 'issues', payload: deployer })).toMatchObject({ status: 'created' });
        expect(jobs.createJob).toHaveBeenLastCalledWith(
            expect.objectContaining({ agentProvider: '9router', agentModel: 'combo-fast', policySnapshot: expect.objectContaining({ routedBy: { id: 'r1', name: 'deployer on 9router' } }) }),
        );
        // Any other repository keeps its policy's own provider.
        expect(await service.handleDelivery({ deliveryId: 'rt-2', event: 'issues', payload: labeledPayload })).toMatchObject({ status: 'created' });
        expect(jobs.createJob).toHaveBeenLastCalledWith(expect.objectContaining({ agentProvider: 'copilot', policySnapshot: expect.objectContaining({ routedBy: null }) }));
    });

    it('routing can send a Jira project to one provider while the code repository decides nothing', async () => {
        const { service, jobs, rules } = await setup();
        rules.list.mockResolvedValue([
            { id: 'r2', position: 0, name: 'PROJ tickets', enabled: true, sourcePlugin: 'jira', scopePattern: 'PROJ', codePlugin: 'github', repositoryPattern: 'acme/*', roles: ['issue_solver'], kinds: ['issue'], labels: [], agentProvider: '9router', agentModel: null },
        ]);
        expect(await service.handleHostEvent(ticketEvent(), 'jira')).toMatchObject({ status: 'created' });
        expect(jobs.createJob).toHaveBeenLastCalledWith(expect.objectContaining({ agentProvider: '9router', sourcePlugin: 'jira', codePlugin: 'github' }));
    });

    it('a routing rule that names a provider which is not installed refuses the work with a visible reason', async () => {
        const { service, jobs, rules, registry, followUp } = await setup();
        rules.list.mockResolvedValue([{ id: 'r1', position: 0, name: 'x', enabled: true, sourcePlugin: null, scopePattern: null, codePlugin: null, repositoryPattern: null, roles: [], kinds: [], labels: [], agentProvider: 'gone', agentModel: null }]);
        registry.get = (id: string) => (id === 'gone' ? undefined : {});
        const outcome = await service.handleHostEvent(ticketEvent(), 'jira');
        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('“gone” is not installed') });
        expect(jobs.createJob).not.toHaveBeenCalled();
        expect(followUp.refused).toHaveBeenCalled();
    });

    it('a reply continues the work on the same SOURCE item (not the code repository\'s issue with that number)', async () => {
        const { service, jobs, jobsRepository } = await setup({ followReplies: true });
        jobsRepository.latestForItem.mockResolvedValue({ role: 'issue_solver', state: 'SUCCEEDED', createdAt: new Date() });
        const reply = ticketEvent({ commentId: 77 }, { commentBody: 'thanks, now also handle empty input' });
        expect(await service.handleHostEvent({ ...reply, deliveryId: 'jira:reply-1' }, 'jira')).toMatchObject({ status: 'created' });
        expect(jobsRepository.latestForItem).toHaveBeenCalledWith('jira', 'PROJ', 12);
        expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ sourcePlugin: 'jira', sourceScope: 'PROJ', issueNumber: 12, repositoryFullName: 'acme/app' }));
    });
});

describe('requestText', () => {
    it('keeps what the person asked and drops the handle', () => {
        expect(requestText('@my-bot please also update the docs', ['@my-bot'])).toBe('please also update the docs');
        expect(requestText('hey @My-Bot, fix the flaky test @my-bot', ['@my-bot'])).toBe('hey , fix the flaky test');
    });
    it('does not eat longer handles that merely start with the bot name', () => {
        expect(requestText('@my-bot2 hi', ['@my-bot'])).toBe('@my-bot2 hi');
    });
    it('is null when only the handle was written', () => {
        expect(requestText('@my-bot', ['@my-bot'])).toBeNull();
        expect(requestText(undefined, ['@my-bot'])).toBeNull();
    });
    it('is capped', () => {
        expect(requestText(`@my-bot ${'x'.repeat(10_000)}`, ['@my-bot'])!.length).toBe(4000);
    });
});

describe('commandText', () => {
    it('is what follows the command', () => {
        expect(commandText('/agent run fix the login test', '/agent run')).toBe('fix the login test');
        expect(commandText('  /AGENT RUN  also add a test  ', '/agent run')).toBe('also add a test');
    });
    it('is null for a bare command or an unrelated comment', () => {
        expect(commandText('/agent run', '/agent run')).toBeNull();
        expect(commandText('/agent runner is broken', '/agent run')).toBe(null);
        expect(commandText('hello', '/agent run')).toBeNull();
    });
});

describe('automatic issue triage', () => {
    const opened = () => ({
        action: 'opened',
        repository: { full_name: 'acme/app' },
        issue: { number: 11, title: 'Crash on retry', html_url: 'https://github.com/acme/app/issues/11', labels: [], user: { login: 'octocat' } },
        sender: { login: 'octocat' },
    });

    function autoContext(options: { enabled?: boolean; maxPerDay?: number; existing?: boolean; existingJobs?: unknown[]; author?: string } = {}) {
        const ctx = createService();
        ctx.deliveries.record.mockResolvedValue(true);
        ctx.configsRepository.findByScope.mockResolvedValue(config);
        ctx.jobs.createJob.mockResolvedValue({ job: { id: 'triage-1' }, created: true });
        ctx.settings.getValue.mockImplementation(async (key: string) =>
            key === 'github.autoTriage' ? (options.enabled ?? true) : key === 'github.autoTriageMaxPerDay' ? (options.maxPerDay ?? 10) : [],
        );
        ctx.jobsRepository.findByIdempotencyKey.mockResolvedValue(options.existing ? { id: 'old-triage' } : null);
        ctx.jobsRepository.list.mockResolvedValue({ jobs: options.existingJobs ?? [], total: (options.existingJobs ?? []).length });
        ctx.issueRevision.mockResolvedValue({ updatedAt: '2026-01-01T00:00:00Z', author: options.author ?? 'octocat', isPullRequest: false });
        return ctx;
    }

    it('starts one triage job for a newly opened issue, keyed by its revision', async () => {
        const { service, jobs } = autoContext();

        const outcome = await service.handleDelivery({ deliveryId: 'auto-1', event: 'issues', payload: opened() });

        expect(outcome).toMatchObject({ status: 'created', jobId: 'triage-1', role: 'issue_triage' });
        expect(jobs.createJob).toHaveBeenCalledWith(
            expect.objectContaining({
                role: 'issue_triage',
                triggerActor: 'auto-triage',
                issueNumber: 11,
                idempotencyKey: 'triage:github:acme/app:11:2026-01-01T00:00:00Z',
                prompt: expect.stringContaining('<triage>'),
            }),
        );
    });

    it('does nothing when the project has not opted in', async () => {
        const { service, jobs, issueRevision } = autoContext({ enabled: false });

        const outcome = await service.handleDelivery({ deliveryId: 'auto-2', event: 'issues', payload: opened() });

        expect(outcome).toMatchObject({ status: 'ignored' });
        expect(jobs.createJob).not.toHaveBeenCalled();
        expect(issueRevision).not.toHaveBeenCalled();
    });

    it('skips a revision that was already triaged and records why', async () => {
        const { service, jobs, deliveries } = autoContext({ existing: true });

        const outcome = await service.handleDelivery({ deliveryId: 'auto-3', event: 'issues', payload: opened() });

        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('already triaged') });
        expect(jobs.createJob).not.toHaveBeenCalled();
        expect(deliveries.settle).toHaveBeenCalledWith('auto-3', 'ignored', expect.stringContaining('already triaged'), null);
    });

    it('stops at the daily cap and records it', async () => {
        const today = Array.from({ length: 10 }, () => ({ sourcePlugin: 'github', role: 'issue_triage', triggerActor: 'auto-triage', createdAt: new Date() }));
        const { service, jobs } = autoContext({ maxPerDay: 10, existingJobs: today });

        const outcome = await service.handleDelivery({ deliveryId: 'auto-4', event: 'issues', payload: opened() });

        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('10 of 10') });
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('never triages an issue authored by the bot', async () => {
        const { service, jobs } = autoContext({ author: 'atlas[bot]' });

        const outcome = await service.handleDelivery({ deliveryId: 'auto-5', event: 'issues', payload: opened() });

        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('authored by the bot') });
        expect(jobs.createJob).not.toHaveBeenCalled();
    });
});

describe('automatic label hand-off', () => {
    const labeled = (label = 'hand-to-agent', number = 7) => ({
        action: 'labeled',
        repository: { full_name: 'acme/app' },
        issue: { number, title: 'Crash on retry', html_url: `https://github.com/acme/app/issues/${number}`, labels: [{ name: label }] },
        label: { name: label },
        sender: { login: 'octocat' },
    });

    function handoffContext(options: { label?: string; maxPerDay?: number; existing?: boolean; existingJobs?: unknown[]; author?: string; noAssignee?: boolean } = {}) {
        const ctx = createService();
        ctx.deliveries.record.mockResolvedValue(true);
        ctx.configsRepository.findByScope.mockResolvedValue(config);
        ctx.jobs.createJob.mockResolvedValue({ job: { id: 'solve-1' }, created: true });
        ctx.settings.getValue.mockImplementation(async (key: string) =>
            key === 'github.autoAssignLabel' ? (options.label ?? 'hand-to-agent') : key === 'github.autoAssignMaxPerDay' ? (options.maxPerDay ?? 5) : [],
        );
        ctx.jobsRepository.findByIdempotencyKey.mockResolvedValue(options.existing ? { id: 'old-solve' } : null);
        ctx.jobsRepository.list.mockResolvedValue({ jobs: options.existingJobs ?? [], total: (options.existingJobs ?? []).length });
        ctx.issueRevision.mockResolvedValue({ updatedAt: '2026-01-01T00:00:00Z', author: options.author ?? 'octocat', isPullRequest: false });
        ctx.apps.findCurrent.mockResolvedValue({ slug: 'atlas', name: 'Atlas', appId: '1', ownerLogin: 'acme', assigneeLogin: options.noAssignee ? null : 'atlas-helper', assigneeGithubId: options.noAssignee ? null : 555 });
        return ctx;
    }

    it('assigns the bot and starts one solve job keyed by the revision', async () => {
        const { service, jobs, setItemAssignee } = handoffContext();

        const outcome = await service.handleDelivery({ deliveryId: 'hand-1', event: 'issues', payload: labeled() });

        expect(outcome).toMatchObject({ status: 'created', jobId: 'solve-1', role: 'issue_solver' });
        expect(setItemAssignee).toHaveBeenCalledWith({}, 'acme/app', 7, 'atlas-helper', 'add');
        expect(jobs.createJob).toHaveBeenCalledWith(
            expect.objectContaining({
                role: 'issue_solver',
                trigger: 'issue_label',
                triggerActor: 'auto-assign',
                issueNumber: 7,
                idempotencyKey: 'auto-assign:github:acme/app:7:2026-01-01T00:00:00Z',
            }),
        );
    });

    it('does nothing for another label', async () => {
        const { service, jobs, setItemAssignee } = handoffContext();

        const outcome = await service.handleDelivery({ deliveryId: 'hand-2', event: 'issues', payload: labeled('bug') });

        expect(outcome).toMatchObject({ status: 'ignored' });
        expect(setItemAssignee).not.toHaveBeenCalled();
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('does nothing when the project has no hand-off label', async () => {
        const { service, jobs } = handoffContext({ label: '' });

        expect(await service.handleDelivery({ deliveryId: 'hand-3', event: 'issues', payload: labeled() })).toMatchObject({ status: 'ignored' });
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('skips a revision that already has a solve job', async () => {
        const { service, jobs, setItemAssignee } = handoffContext({ existing: true });

        const outcome = await service.handleDelivery({ deliveryId: 'hand-4', event: 'issues', payload: labeled() });

        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('already has a solve job') });
        expect(jobs.createJob).not.toHaveBeenCalled();
        expect(setItemAssignee).not.toHaveBeenCalled();
    });

    it('stops at the daily cap', async () => {
        const today = Array.from({ length: 5 }, () => ({ sourcePlugin: 'github', role: 'issue_solver', triggerActor: 'auto-assign', createdAt: new Date() }));
        const { service, jobs } = handoffContext({ maxPerDay: 5, existingJobs: today });

        const outcome = await service.handleDelivery({ deliveryId: 'hand-5', event: 'issues', payload: labeled() });

        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('5 of 5') });
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('needs an assignable account before starting work', async () => {
        const { service, jobs, setItemAssignee } = handoffContext({ noAssignee: true });

        const outcome = await service.handleDelivery({ deliveryId: 'hand-6', event: 'issues', payload: labeled() });

        expect(outcome).toMatchObject({ status: 'ignored', reason: expect.stringContaining('no assignable account') });
        expect(setItemAssignee).not.toHaveBeenCalled();
        expect(jobs.createJob).not.toHaveBeenCalled();
    });
});
