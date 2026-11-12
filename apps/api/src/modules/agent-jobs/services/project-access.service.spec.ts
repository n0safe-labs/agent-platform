import { describe, expect, it, vi } from 'vitest';
import { ProjectAccessService } from './project-access.service';

type Row = Record<string, any>;

type Reach = { platform: string; platformName: string; scope: string; kind: 'repository' | 'project'; capabilities: string[]; via: string[] };

function setup(options: { jobState?: string; codeHosts?: string[]; links?: Array<{ name: string; capability: 'code-read' | 'code-write'; platform: string; pattern: string }>; reachable?: Reach[]; visible?: string[] } = {}) {
    const requests: Row[] = [];
    const repos: Row[] = [];
    const job: Row = {
        id: 'job-1',
        state: options.jobState ?? 'WAITING_FOR_INPUT',
        sourcePlugin: 'jira',
        sourceScope: 'PROJ',
        codePlugin: 'github',
        repositoryFullName: 'acme/app',
        prompt: null,
        triggerRequest: 'fix it',
        startedAt: new Date(0),
    };
    const repository = {
        listRepositories: vi.fn(async () => repos),
        upsertRepository: vi.fn(async (values: Row) => {
            repos.push({ id: `r${repos.length}`, ...values });
            return repos.at(-1);
        }),
        removeRepository: vi.fn(),
        requestsForJob: vi.fn(async () => requests),
        createRequests: vi.fn(async (rows: Row[]) => {
            const created = rows.map((row, i) => ({ id: `q${requests.length + i}`, status: 'pending', remember: false, createdAt: new Date(), decidedAt: null, ...row }));
            requests.push(...created);
            return created;
        }),
        findRequest: vi.fn(async (id: string) => requests.find((r) => r.id === id) ?? null),
        decide: vi.fn(async (id: string, patch: Row) => {
            const row = requests.find((r) => r.id === id && r.status === 'pending');
            if (!row) return null;
            Object.assign(row, patch, { decidedAt: new Date() });
            return row;
        }),
        listRequests: vi.fn(),
    };
    const jobs = {
        findById: vi.fn(async () => job),
        transition: vi.fn(async (_id: string, from: string[], to: string, patch: Row) => {
            if (!from.includes(job.state)) return null;
            Object.assign(job, patch, { state: to });
            return job;
        }),
    };
    const events = { record: vi.fn(async () => undefined) };
    const followUp = { needsAccess: vi.fn(async () => undefined) };
    const hosts = options.codeHosts ?? ['github'];
    const registry = {
        codeHost: vi.fn(async (id: string) => {
            if (!hosts.includes(id)) throw new Error('no such code host');
            return { plugin: { manifest: { name: id } }, ctx: {}, facet: { listRepositories: async () => (options.visible ?? []).map((fullName) => ({ fullName })) } };
        }),
    };
    const platformEvents = { emit: vi.fn() };
    // A link covers a target by platform + glob; write covers read.
    const links = {
        reachable: vi.fn(async () => options.reachable ?? []),
        allows: vi.fn(async (_subject: unknown, capability: string, target: { platform: string; scope: string }) => {
            const hit = (options.links ?? []).find(
                (l) => l.platform === target.platform && new RegExp(`^${l.pattern.replace(/\*/g, '.*')}$`).test(target.scope) && (l.capability === capability || (capability === 'code-read' && l.capability === 'code-write')),
            );
            return hit ? { id: 'link-id-1234', name: hit.name } : null;
        }),
    };
    const service = new ProjectAccessService(repository as never, jobs as never, events as never, followUp as never, registry as never, platformEvents as never, links as never);
    return { service, job, requests, repos, repository, jobs, followUp, links };
}

describe('ProjectAccessService', () => {
    it('grants: project repositories, the legacy list and approved requests, write winning', async () => {
        const { service, job, repos, requests } = setup();
        repos.push({ codePlugin: 'github', repository: 'acme/api', access: 'read', purpose: 'the API', baseBranch: null });
        requests.push({ id: 'q0', codePlugin: 'github', repository: 'acme/api', access: 'write', status: 'approved', reason: 'migration' });
        requests.push({ id: 'q1', codePlugin: 'github', repository: 'acme/denied', access: 'read', status: 'denied', reason: '' });
        const grants = await service.grantsFor(job as never, { scopeRepositories: ['acme/lib', 'acme/app'] });
        expect(grants.map((g) => `${g.repository}:${g.access}:${g.via}`).sort()).toEqual(['acme/api:write:request', 'acme/lib:read:legacy']);
    });

    it('records only unmet requests on connected code platforms, and tells the requester', async () => {
        const { service, job, followUp } = setup();
        const { pending, problems } = await service.request(job as never, [{ codePlugin: 'github', repository: 'acme/api', access: 'read', purpose: '', baseBranch: null, via: 'project' }], [
            { codePlugin: 'github', repository: 'acme/api', access: 'read', reason: 'already have it' },
            { codePlugin: 'github', repository: 'acme/web', access: 'write', reason: 'the UI' },
            { codePlugin: 'gitlab', repository: 'grp/x', access: 'read', reason: '' },
        ]);
        expect(pending.map((r) => r.repository)).toEqual(['acme/web']);
        expect(problems[0]).toMatch(/gitlab/);
        expect(followUp.needsAccess).toHaveBeenCalledOnce();
    });

    it('requeues the job only once every request is decided, with the decisions spelled out', async () => {
        const { service, job } = setup();
        await service.request(job as never, [], [
            { codePlugin: 'github', repository: 'acme/a', access: 'read', reason: '' },
            { codePlugin: 'github', repository: 'acme/b', access: 'write', reason: '' },
        ]);
        await service.decide('q0', { approve: true }, 'admin');
        expect(job.state).toBe('WAITING_FOR_INPUT');
        await service.decide('q1', { approve: false }, 'admin');
        expect(job.state).toBe('QUEUED');
        expect(job.triggerRequest).toContain('acme/a (read): GRANTED');
        expect(job.triggerRequest).toContain('acme/b (write): DENIED');
        expect(job.workerId).toBeNull();
    });

    it('"remember" adds the repository to the project; a decided request cannot be decided again', async () => {
        const { service, job, repos } = setup();
        await service.request(job as never, [], [{ codePlugin: 'github', repository: 'acme/a', access: 'write', reason: 'shared types' }]);
        await service.decide('q0', { approve: true, remember: true }, 'admin');
        expect(repos).toEqual([expect.objectContaining({ sourcePlugin: 'jira', sourceScope: 'PROJ', repository: 'acme/a', access: 'write', purpose: 'shared types' })]);
        await expect(service.decide('q0', { approve: false }, 'admin')).rejects.toThrow(/already decided/);
    });

    it('a denial never writes a standing grant, even with remember', async () => {
        const { service, job, repos } = setup();
        await service.request(job as never, [], [{ codePlugin: 'github', repository: 'acme/a', access: 'write', reason: '' }]);
        await service.decide('q0', { approve: false, remember: true }, 'admin');
        expect(repos).toEqual([]);
    });

    it('a link that covers the request approves it on the spot; a read link never approves a write', async () => {
        const { service, job, followUp } = setup({ links: [{ name: 'shared libs', capability: 'code-read', platform: 'github', pattern: 'acme/*' }] });
        const { pending, approved } = await service.request(job as never, [], [
            { codePlugin: 'github', repository: 'acme/lib', access: 'read', reason: '' },
            { codePlugin: 'github', repository: 'acme/lib2', access: 'write', reason: '' },
            { codePlugin: 'github', repository: 'other/x', access: 'read', reason: '' },
        ]);
        expect(approved.map((r) => `${r.repository}:${r.decidedBy}`)).toEqual(['acme/lib:link:shared libs']);
        expect(pending.map((r) => r.repository)).toEqual(['acme/lib2', 'other/x']);
        // The administrator is only told about what is really waiting.
        expect(followUp.needsAccess).toHaveBeenCalledWith(job, pending);
    });

    it('with auto-approval off (the bound), the same request waits for a person', async () => {
        const { service, job } = setup({ links: [{ name: 'l', capability: 'code-write', platform: 'github', pattern: '*' }] });
        const { pending, approved } = await service.request(job as never, [], [{ codePlugin: 'github', repository: 'acme/lib', access: 'write', reason: '' }], { auto: false });
        expect(approved).toEqual([]);
        expect(pending).toHaveLength(1);
    });

    it('requeues a running job that links fully approved, keeping its worker for cleanup', async () => {
        const { service, job, jobs } = setup({ jobState: 'RUNNING', links: [{ name: 'l', capability: 'code-read', platform: 'github', pattern: '*' }] });
        const { approved } = await service.request(job as never, [], [{ codePlugin: 'github', repository: 'acme/lib', access: 'read', reason: '' }]);
        (job as { workerId?: string }).workerId = 'w-1';
        expect(await service.requeueApproved(job as never, approved)).toBe(true);
        expect(job.state).toBe('QUEUED');
        expect(job.triggerRequest).toContain('acme/lib (read): GRANTED');
        expect((job as { workerId?: string }).workerId).toBe('w-1'); // cleanup of the old container still finds it
        expect(jobs.transition).toHaveBeenCalledWith('job-1', ['STARTING', 'RUNNING'], 'QUEUED', expect.anything());
    });
    describe('what the ticket names', () => {
        const reach = (scope: string, capability: 'code-read' | 'code-write'): Reach => ({ platform: 'github', platformName: 'GitHub', scope, kind: 'repository', capabilities: [capability], via: ['Portal to API'] });

        it('grants, up front and at the link\'s own access level, the repositories the ticket names and a link covers', async () => {
            const { service, job } = setup({ reachable: [reach('acme/admin-api', 'code-write'), reach('acme/web', 'code-read'), reach('acme/billing-service', 'code-write')] });
            const grants = await service.mentionedGrants(job as never, 'The portal bug is really in the admin-api; compare with acme/web.');
            expect(grants.map((g) => `${g.repository}:${g.access}:${g.via}`)).toEqual(['acme/web:read:link', 'acme/admin-api:write:link']);
            expect(await service.mentionedGrants(job as never, '  ')).toEqual([]);
            expect(await service.mentionedGrants(job as never, 'Nothing about any repository here')).toEqual([]);
        });

        it('never re-grants, or offers, what an administrator already denied for this job', async () => {
            const { service, job, requests } = setup({ reachable: [reach('acme/admin-api', 'code-write')], visible: ['acme/admin-api'] });
            requests.push({ id: 'q9', codePlugin: 'github', repository: 'acme/admin-api', access: 'write', status: 'denied', reason: '' });
            expect(await service.mentionedGrants(job as never, 'Fix admin-api')).toEqual([]);
            expect(await service.requestable(job as never, 'Fix admin-api', [])).toEqual([]);
        });

        it('never grants anything a link does not cover, however clearly the ticket names it', async () => {
            const { service, job } = setup({ reachable: [] });
            expect(await service.mentionedGrants(job as never, 'Fix admin-api and acme/billing-service')).toEqual([]);
        });

        it('lists what the agent may ask for: linked ones are approved at once, ticket-named ones wait for a person', async () => {
            const { service, job } = setup({
                reachable: [reach('acme/admin-api', 'code-write'), reach('acme/lib', 'code-read')],
                visible: ['acme/admin-api', 'acme/billing-service', 'acme/app', 'acme/unrelated'],
            });
            const have = [{ codePlugin: 'github', repository: 'acme/lib', access: 'read' as const, purpose: '', baseBranch: null, via: 'project' as const }];
            const list = await service.requestable(job as never, 'It touches the admin-api and the billing-service', have);
            expect(list).toEqual([
                { codePlugin: 'github', repository: 'acme/admin-api', access: 'write', preApproved: true },
                { codePlugin: 'github', repository: 'acme/billing-service', access: 'write', preApproved: false },
            ]);
        });
    });
});
