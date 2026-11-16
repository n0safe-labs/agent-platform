import { describe, expect, it, vi } from 'vitest';
import { assistantCardSchema } from '@agent-platform/api-contracts';
import type { ChatMessage, ChatResult } from '@agent-platform/plugin-sdk';
import { runAssistantLoop, type LoopModel, type LoopMessage } from './assistant-loop';
import { AssistantToolsService, MAX_JOBS_PER_MESSAGE, TOOL_DEFINITIONS } from './assistant-tools';

const JOB = '11111111-1111-1111-1111-111111111111';
const pr = (number: number, extra: Record<string, unknown> = {}) => ({ number, title: `PR ${number}`, author: 'sam', state: 'open', draft: false, updatedAt: '2026-11-12T10:00:00Z', url: `https://github.com/N0SAFE/deployer/pull/${number}`, headRef: `b${number}`, baseRef: 'main', checks: 'success', labels: [], ...extra });

function build(options: { repos?: string[]; prs?: any[]; inbox?: any } = {}) {
    const repos = options.repos ?? ['N0SAFE/deployer', 'N0SAFE/deployer-docs', 'acme/shop-web', 'other/shop-web'];
    const plugin = { manifest: { id: 'github' }, codeHost: { listRepositories: async () => repos.map((fullName) => ({ fullName })) }, workSource: { listScopes: async () => repos.map((id) => ({ id, label: id, kind: 'repository' })) } };
    const registry = { enabledWith: async () => [{ plugin, ctx: {} }] };
    const job = { id: JOB, state: 'FAILED', role: 'issue_solver', issueTitle: 'Review PR 5', repositoryFullName: 'N0SAFE/deployer', failureMessage: 'tests failed', resultSummary: 'It broke' };
    const reviews = { request: vi.fn(async () => ({ job: { ...job, id: '22222222-2222-2222-2222-222222222222', state: 'QUEUED' }, created: true })) };
    const jobs = {
        getJobOrThrow: vi.fn(async (id: string) => ({ ...job, id })),
        getEvents: vi.fn(async () => [{ createdAt: '2026-11-12T10:00:01.000Z', level: 'info', type: 'job.started', message: 'Started' }, { createdAt: '2026-11-12T10:00:09.000Z', level: 'error', type: 'job.failed', message: 'Tests failed: 3' }]),
        cancel: vi.fn(async (id: string) => ({ ...job, id, state: 'CANCELLED' })),
        retry: vi.fn(async (id: string) => ({ job: { ...job, id: '33333333-3333-3333-3333-333333333333', state: 'QUEUED' }, created: true })),
        list: vi.fn(async () => ({ jobs: [job], total: 1 })),
    };
    const insights = {
        listPullRequests: vi.fn(async () => options.prs ?? [pr(110), pr(112), pr(111)]),
        getPullRequest: vi.fn(async (input: { number: number }) => (input.number === 112 ? { ...pr(112), body: 'Body', additions: 1, deletions: 2, changedFiles: 3, commits: 1, headSha: 'a', baseSha: 'b', mergeable: true, reviewers: ['kim'] } : null)),
        listCommits: vi.fn(async () => [{ sha: 'abcdef1234567', message: 'Fix\nbody', author: 'a', date: 'd', url: 'https://x' }]),
        listReleases: vi.fn(async () => []),
        listBranches: vi.fn(async () => ['main', 'feat/x']),
        checksFor: vi.fn(async () => ({ ref: 'main', state: 'failure', items: [{ name: 'ci', status: 'failure', url: null, summary: 'boom' }] })),
        explain: vi.fn(async () => 'the host has no insight'),
    };
    const repository = {
        jobStats: vi.fn(async () => ({ started: 4, succeeded: 2, failed: 1, waiting: 1, avgSeconds: 90, busiest: { project: 'N0SAFE/deployer', count: 3 } })),
        inboxCounts: vi.fn(async () => options.inbox ?? { repositoryAccess: 1, capability: 2, person: 1, environment: 0 }),
        inboxDetails: vi.fn(async () => ({ repositoryAccess: [{ repository: 'a/b', access: 'read', project: 'N0SAFE/deployer', reason: 'needs types' }], capability: [{ kind: 'web_host', scope: 'github:x', reason: 'docs' }, { kind: 'budget', scope: 'github:y', reason: '' }], person: [{ login: 'newbie', attempts: 2 }], environment: [] })),
        knowledgeSources: vi.fn(async () => [{ name: 'Docs', kind: 'web', scope: 'global', status: 'idle', live: false, enabled: true, lastSyncAt: new Date('2026-11-01T00:00:00Z'), error: null }]),
    };
    const environments = { runs: vi.fn(async () => [{ jobId: JOB, environmentName: 'staging', summary: 'ok', passed: 3, failed: 1, skipped: 0, createdAt: new Date('2026-11-12T10:00:00Z') }, { jobId: JOB, environmentName: 'preview', summary: '', passed: 1, failed: 0, skipped: 0, createdAt: new Date('2026-11-11T10:00:00Z') }]), list: vi.fn(async () => []) };
    const playbook = { id: '44444444-4444-4444-4444-444444444444', slug: 'weekly-summary', name: 'Weekly summary', description: 'What changed', mode: 'investigate', enabled: true, instruction: 'x {{repository}}', variables: [{ key: 'repository', label: 'Repository', type: 'repository', required: true, default: null, options: [], help: '' }] };
    const playbooks = {
        list: vi.fn(async () => [playbook, { ...playbook, id: '5', slug: 'off', name: 'Off', enabled: false }]),
        getBySlug: vi.fn(async (slug: string) => (slug === 'weekly-summary' ? playbook : null)),
        render: vi.fn(async (_id: string, vars: Record<string, string>) => ({ instruction: 'x', missing: vars.repository ? [] : ['repository'] })),
        run: vi.fn(async () => ({ jobId: '22222222-2222-2222-2222-222222222222', created: true })),
    };
    const service = new AssistantToolsService(registry as any, reviews as any, environments as any, jobs as any, {} as any, {} as any, {} as any, insights as any, repository as any, playbooks as any, { list: vi.fn(), start: vi.fn(), message: vi.fn(), answer: vi.fn(), stop: vi.fn() } as any);
    return { service, reviews, jobs, insights, repository, environments, playbooks };
}

const ctx = (role: 'admin' | 'viewer' = 'admin') => ({ actor: 'sam', role, scope: null });
const run = (b: ReturnType<typeof build>, name: string, args: Record<string, unknown>, role: 'admin' | 'viewer' = 'admin') => b.service.forSend(ctx(role)).execute(name, args);

const call = (name: string, args: unknown, id = 'c1'): ChatResult => ({ message: { role: 'assistant', content: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] } });
const answer = (content: string): ChatResult => ({ message: { role: 'assistant', content } });
const scripted = (script: ChatResult[]): { model: LoopModel; seen: ChatMessage[][] } => {
    const seen: ChatMessage[][] = [];
    return { seen, model: { chat: async (input) => (seen.push(input.messages.map((m) => ({ ...m }))), script.shift()!) } };
};
const tool = (messages: LoopMessage[], name: string) => messages.filter((m) => m.role === 'tool' && m.toolName === name);

describe('the tool list', () => {
    it('has every new tool once, with a schema', () => {
        const names = TOOL_DEFINITIONS.map((t) => t.name);
        for (const name of ['list_pull_requests', 'get_pull_request', 'list_commits', 'list_releases', 'list_branches', 'get_checks', 'get_job_log', 'cancel_job', 'retry_job', 'list_inbox', 'platform_stats', 'list_test_runs', 'list_knowledge_sources', 'propose_action', 'find_projects']) expect(names).toContain(name);
        expect(new Set(names).size).toBe(names.length);
    });
});

describe('scenario: "start a review on the latest PR of the deployer repo of the n0safe account"', () => {
    it('looks the pull requests up, then proposes instead of asking for a number or starting', async () => {
        const b = build();
        const { model, seen } = scripted([
            call('list_pull_requests', { repository: 'the deployer repo of the n0safe account', state: 'all', limit: 1 }),
            call('propose_action', { kind: 'review', title: 'Review N0SAFE/deployer#112', summary: 'Review the latest pull request', details: [{ label: 'Repository', value: 'N0SAFE/deployer' }, { label: 'Pull request', value: '#112 PR 112' }], request: { repository: 'N0SAFE/deployer', target: { type: 'pull_request', number: 112 }, instruction: 'review it' } }, 'c2'),
            answer('Waiting for your confirmation to review N0SAFE/deployer#112.'),
        ]);
        const out = await runAssistantLoop({ model, tools: b.service.forSend(ctx()), system: 's', history: [{ role: 'user', content: 'start a review on the latest PR of the deployer repo of the n0safe account' }] });
        expect(out.messages.filter((m) => m.role === 'tool').map((m) => m.toolName)).toEqual(['list_pull_requests', 'propose_action']);
        const list = tool(out.messages, 'list_pull_requests')[0]!;
        expect(list.tool!.card).toMatchObject({ type: 'pull_requests', repository: 'N0SAFE/deployer' });
        expect((list.tool!.card as { items: Array<{ number: number }> }).items[0]!.number).toBe(112);
        const proposal = tool(out.messages, 'propose_action')[0]!;
        expect(assistantCardSchema.parse(proposal.tool!.card)).toMatchObject({ type: 'proposal', status: 'pending', kind: 'review', jobId: null });
        expect(proposal.tool!.request).toMatchObject({ tool: 'start_review', args: { repository: 'N0SAFE/deployer', target: { number: 112 } } });
        expect(b.reviews.request).not.toHaveBeenCalled();
        // The host listed 110, 112, 111: with limit 1 the model gets the highest number only.
        const given = seen[1]!.at(-1)!.content;
        expect(given).toContain('"number":112');
        expect(given).not.toContain('"number":111');
        expect(out.messages.at(-1)).toMatchObject({ role: 'assistant' });
    });
});

describe('scenario: an ambiguous repository', () => {
    it('lists at most 5 candidates for ONE question and does not call the host', async () => {
        const b = build();
        const { model } = scripted([call('list_pull_requests', { repository: 'shop-web' }), answer('Which one: acme/shop-web or other/shop-web?')]);
        const out = await runAssistantLoop({ model, tools: b.service.forSend(ctx()), system: 's', history: [{ role: 'user', content: 'latest pr of shop-web' }] });
        const row = tool(out.messages, 'list_pull_requests')[0]!;
        expect(row.content).toMatch(/ONE short question/);
        expect(row.tool!.card).toMatchObject({ type: 'projects' });
        expect((row.tool!.card as { items: unknown[] }).items).toHaveLength(2);
        expect(b.insights.listPullRequests).not.toHaveBeenCalled();
        expect(out.messages.at(-1)!.content).toContain('Which one');
    });
});

describe('scenario: "why did job X fail"', () => {
    it('reads the job, then its log', async () => {
        const b = build();
        const { model, seen } = scripted([call('get_job', { id: JOB }), call('get_job_log', { id: JOB }, 'c2'), answer('Three tests failed.')]);
        const out = await runAssistantLoop({ model, tools: b.service.forSend(ctx()), system: 's', history: [{ role: 'user', content: `why did job ${JOB} fail` }] });
        expect(out.messages.filter((m) => m.role === 'tool').map((m) => m.toolName)).toEqual(['get_job', 'get_job_log']);
        expect(b.jobs.getEvents).toHaveBeenCalledWith(JOB, 0, 40, true);
        const log = tool(out.messages, 'get_job_log')[0]!;
        expect(log.tool!.card).toBeNull();
        expect(log.content).toContain('FAILED');
        expect(log.content).toContain('10:00:09 error job.failed: Tests failed: 3');
        expect(seen[2]!.at(-1)!.content).toContain('Tests failed: 3');
    });
});

describe('repository insight tools', () => {
    it('resolves owner/name#number and links, and reads a pull request', async () => {
        const b = build();
        const byNumber = await run(b, 'get_pull_request', { repository: 'N0SAFE/deployer#112' });
        expect(byNumber.card).toMatchObject({ type: 'pull_request', repository: 'N0SAFE/deployer', item: { number: 112 } });
        const byLink = await run(b, 'get_pull_request', { repository: 'https://github.com/N0SAFE/deployer/pull/112' });
        expect(byLink.card).toMatchObject({ type: 'pull_request' });
        expect(b.insights.getPullRequest).toHaveBeenLastCalledWith({ repository: 'N0SAFE/deployer', number: 112 });
        const missing = await run(b, 'get_pull_request', { repository: 'N0SAFE/deployer', number: 999 });
        expect(missing.card).toMatchObject({ type: 'refused' });
        expect(missing.text).toContain('the host has no insight');
    });

    it('an unknown repository is not invented, a plausible owner/name is tried', async () => {
        const b = build();
        expect((await run(b, 'list_pull_requests', { repository: 'nonexistent' })).text).toMatch(/No repository matches/);
        await run(b, 'list_pull_requests', { repository: 'someone/else' });
        expect(b.insights.listPullRequests).toHaveBeenCalledWith(expect.objectContaining({ repository: 'someone/else' }));
    });

    it('commits, releases, branches and checks', async () => {
        const b = build();
        expect((await run(b, 'list_commits', { repository: 'N0SAFE/deployer', limit: 3 })).card).toMatchObject({ type: 'commits', ref: 'default branch', items: [{ sha: 'abcdef123456', message: 'Fix' }] });
        const releases = await run(b, 'list_releases', { repository: 'N0SAFE/deployer' });
        expect(releases.card).toMatchObject({ type: 'releases', items: [] });
        expect(releases.text).toContain('No releases');
        const branches = await run(b, 'list_branches', { repository: 'N0SAFE/deployer' });
        expect(branches.text).toContain('feat/x');
        expect(branches.card).toBeUndefined();
        expect((await run(b, 'get_checks', { repository: 'N0SAFE/deployer', ref: 'main' })).card).toMatchObject({ type: 'checks', state: 'failure' });
        expect((await run(b, 'get_checks', { repository: 'N0SAFE/deployer' })).text).toMatch(/^Error: ref/);
    });
});

describe('state-changing tools and proposals', () => {
    it('cancel and retry are for administrators, retry counts against the cap', async () => {
        const b = build();
        expect((await run(b, 'cancel_job', { id: JOB }, 'viewer')).card).toMatchObject({ type: 'refused' });
        expect((await run(b, 'retry_job', { id: JOB }, 'viewer')).card).toMatchObject({ type: 'refused' });
        expect(b.jobs.cancel).not.toHaveBeenCalled();
        const execute = b.service.forSend(ctx());
        expect((await execute.execute('cancel_job', { id: JOB })).card).toMatchObject({ type: 'job', job: { state: 'CANCELLED' } });
        for (let i = 0; i < MAX_JOBS_PER_MESSAGE; i++) expect((await execute.execute('retry_job', { id: JOB })).actions?.[0]).toMatchObject({ kind: 'job_started' });
        expect((await execute.execute('retry_job', { id: JOB })).card).toMatchObject({ type: 'refused' });
        expect((await execute.execute('start_review', { repository: 'N0SAFE/deployer', target: { type: 'pull_request', number: 1 } })).card).toMatchObject({ type: 'refused' });
    });

    it('propose_action validates, stores the exact request and has no side effect', async () => {
        const b = build();
        const request = { repository: 'N0SAFE/deployer', target: 'pr 5', instruction: 'go' };
        const ok = await run(b, 'propose_action', { kind: 'review', title: 'Review', summary: 'S', details: [{ label: 'a', value: 'b' }, { label: '', value: 'x' }], request });
        expect(ok.card).toMatchObject({ type: 'proposal', status: 'pending', details: [{ label: 'a', value: 'b' }] });
        expect(ok.request).toEqual({ tool: 'start_review', args: request });
        expect(b.reviews.request).not.toHaveBeenCalled();
        expect(b.jobs.cancel).not.toHaveBeenCalled();
        expect((await run(b, 'propose_action', { kind: 'nope', title: 't', summary: 's', request })).text).toMatch(/^Error: kind/);
        expect((await run(b, 'propose_action', { kind: 'review', title: 't', summary: 's', request: { repository: 'N0SAFE/deployer' } })).text).toMatch(/^Error: request.target/);
        expect((await run(b, 'propose_action', { kind: 'test', title: 't', summary: 's', request: { repository: 'N0SAFE/deployer' } })).text).toMatch(/instruction/);
        expect((await run(b, 'propose_action', { kind: 'review', title: 't', summary: 's', request: { repository: 'shop-web', target: 'pr 1' } })).text).toMatch(/several/);
        expect((await run(b, 'propose_action', { kind: 'cancel', title: 't', summary: 's', request: { id: 'bad' } })).text).toMatch(/UUID/);
        expect((await run(b, 'propose_action', { kind: 'cancel', title: 't', summary: 's', request: { id: JOB } }, 'viewer')).card).toMatchObject({ type: 'refused' });
        expect((await run(b, 'propose_action', { kind: 'cancel', title: 'Cancel', summary: 's', request: { id: JOB } })).request).toEqual({ tool: 'cancel_job', args: { id: JOB } });
    });
});

describe('platform tools', () => {
    it('platform_stats uses the jobs repository and builds a stats card', async () => {
        const b = build();
        const out = await run(b, 'platform_stats', { period: 'week' });
        expect(b.repository.jobStats).toHaveBeenCalledTimes(1);
        const since = (b.repository.jobStats.mock.calls[0] as unknown as [Date])[0];
        expect(Date.now() - since.getTime()).toBeGreaterThan(6.9 * 86_400_000);
        expect(assistantCardSchema.parse(out.card)).toMatchObject({ type: 'stats', title: 'Last 7 days' });
        const items = (out.card as { items: Array<{ label: string; value: string }> }).items;
        expect(items.find((i) => i.label === 'Pending requests')!.value).toBe('3');
        expect(items.find((i) => i.label === 'Busiest project')!.value).toBe('N0SAFE/deployer');
        await run(b, 'platform_stats', {});
        expect((b.repository.jobStats.mock.calls[1] as unknown as [Date])[0].getUTCHours()).toBe(0);
    });

    it('list_inbox gives administrators the details and members only the counts', async () => {
        const b = build();
        const admin = await run(b, 'list_inbox', {});
        const items = (admin.card as { items: Array<{ kind: string; href: string; title: string }> }).items;
        expect(items.map((i) => i.kind)).toEqual(['repository_access', 'capability', 'capability', 'person']);
        expect(items.map((i) => i.href)).toEqual(['/approvals', '/requests', '/requests', '/access']);
        expect(admin.text).toContain('newbie');
        const member = await run(b, 'list_inbox', {}, 'viewer');
        const counts = (member.card as { items: Array<{ title: string; href: string }> }).items;
        expect(counts.map((i) => i.title)).toEqual(['1 repository access approval(s)', '2 agent capability request(s)', '1 sign-in request(s)']);
        expect(member.text).not.toContain('newbie');
        expect(b.repository.inboxDetails).toHaveBeenCalledTimes(1);
        const empty = build({ inbox: { repositoryAccess: 0, capability: 0, person: 0, environment: 0 } });
        expect((await run(empty, 'list_inbox', {})).text).toBe('Nothing is waiting.');
    });

    it('list_test_runs filters by environment, list_knowledge_sources lists sources', async () => {
        const b = build();
        const runs = await run(b, 'list_test_runs', { environment: 'staging' });
        expect(runs.text).toContain('staging');
        expect(runs.text).not.toContain('preview');
        expect(runs.card).toMatchObject({ type: 'stats', title: 'Test runs on staging' });
        expect((await run(b, 'list_knowledge_sources', {})).card).toMatchObject({ type: 'knowledge', hits: [{ title: 'Docs' }] });
    });

    it('find_projects ranks, filters and shows the same repository once', async () => {
        const b = build({ repos: ['N0SAFE/deployer', 'N0SAFE/deployer-docs', 'acme/portal'] });
        const out = await run(b, 'find_projects', { query: 'the deployer repo of the n0safe account' });
        const items = (out.card as { items: Array<{ label: string; scope: string | null; repository: string | null; note: string }> }).items;
        expect(items.map((i) => i.label)).toEqual(['N0SAFE/deployer', 'N0SAFE/deployer-docs']);
        expect(items[0]!.note).toBe('Work project and code repository');
        for (const item of items) {
            const values = [item.label, item.scope, item.repository].filter(Boolean);
            expect(new Set(values).size).toBe(values.length);
        }
    });
});

describe('playbook tools', () => {
    it('lists the enabled playbooks with their variables', async () => {
        const out = await run(build(), 'list_playbooks', {});
        expect(out.text).toContain('weekly-summary');
        expect(out.text).toContain('repository*');
        expect(out.text).not.toContain('off:');
        expect((await run(build(), 'list_playbooks', { query: 'zzz' })).text).toContain('No playbook matches');
    });

    it('runs a playbook through the service and returns a job card with the mode as intent', async () => {
        const b = build();
        const out = await run(b, 'run_playbook', { slug: 'weekly-summary', variables: { repository: 'N0SAFE/deployer' } });
        expect(b.playbooks.run).toHaveBeenCalledWith({ playbookId: '44444444-4444-4444-4444-444444444444', variables: { repository: 'N0SAFE/deployer' }, actor: 'sam' });
        expect(out.card).toMatchObject({ type: 'job', intent: 'investigate' });
    });

    it('asks for a missing variable and never starts without it', async () => {
        const b = build();
        const out = await run(b, 'run_playbook', { slug: 'weekly-summary', variables: {} });
        expect(out.text).toContain('needs Repository');
        expect(b.playbooks.run).not.toHaveBeenCalled();
        expect((await run(b, 'run_playbook', { slug: 'nope' })).text).toContain('no playbook');
    });

    it('counts against the jobs-per-message cap', async () => {
        const b = build();
        const tools = b.service.forSend(ctx());
        for (let i = 0; i < MAX_JOBS_PER_MESSAGE; i++) await tools.execute('run_playbook', { slug: 'weekly-summary', variables: { repository: 'N0SAFE/deployer' } });
        const out = await tools.execute('run_playbook', { slug: 'weekly-summary', variables: { repository: 'N0SAFE/deployer' } });
        expect(out.text).toContain('Refused');
        expect(b.playbooks.run).toHaveBeenCalledTimes(MAX_JOBS_PER_MESSAGE);
    });
});
