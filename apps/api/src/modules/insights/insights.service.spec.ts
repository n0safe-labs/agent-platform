import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeInsightError, InsightError, InsightsService } from './insights.service';
import { InsightsController } from './insights.controller';

function host(id: string, opts: { knows?: boolean; insight?: unknown | null } = {}) {
    const access = opts.knows === false ? vi.fn().mockRejectedValue(new Error('not installed')) : vi.fn().mockResolvedValue({});
    const insight =
        opts.insight === undefined
            ? { listPullRequests: vi.fn().mockResolvedValue([{ number: 1 }]), listBranches: vi.fn().mockResolvedValue(['main']), checksFor: vi.fn().mockResolvedValue(null), getPullRequest: vi.fn(), listCommits: vi.fn(), listReleases: vi.fn() }
            : opts.insight;
    const plugin = { manifest: { id }, codeHost: { gateway: { access, ...(insight ? { insight } : {}) }, listRepositories: vi.fn().mockResolvedValue([]) } };
    return { plugin, insight: insight as Record<string, ReturnType<typeof vi.fn>> | null, access };
}

function service(hosts: ReturnType<typeof host>[], now = () => 0) {
    const registry = {
        get: (id: string) => hosts.find((entry) => entry.plugin.manifest.id === id) && {},
        enabledWith: vi.fn().mockResolvedValue(hosts.map((entry) => ({ plugin: entry.plugin, ctx: {} }))),
        codeHost: vi.fn(async (id: string) => {
            const found = hosts.find((entry) => entry.plugin.manifest.id === id);
            if (!found) throw new Error(`The platform plugin "${id}" is not installed`);
            return { plugin: found.plugin, facet: found.plugin.codeHost, ctx: {} };
        }),
    };
    return { registry, svc: new InsightsService(registry as never, now) };
}

afterEach(() => vi.useRealTimers());

describe('InsightsService host resolution', () => {
    it('asks code hosts in order and the first that knows the repository wins; the answer is cached for 5 minutes', async () => {
        let t = 0;
        const gitlab = host('gitlab', { knows: false });
        const github = host('github');
        const { svc, registry } = service([gitlab, github], () => t);
        await svc.listBranches({ repository: 'a/b' });
        expect(github.insight!.listBranches).toHaveBeenCalledWith({ repository: 'a/b' });
        await svc.listBranches({ repository: 'a/b', limit: 2 });
        expect(registry.enabledWith).toHaveBeenCalledTimes(1);
        t = 5 * 60_000 + 1;
        await svc.listBranches({ repository: 'a/b', limit: 3 });
        expect(registry.enabledWith).toHaveBeenCalledTimes(2);
    });

    it('treats a repository the host lists as known even when access fails', async () => {
        const gitlab = host('gitlab', { knows: false });
        gitlab.plugin.codeHost.listRepositories.mockResolvedValue([{ fullName: 'Grp/Proj' }]);
        const { svc } = service([gitlab]);
        expect(await svc.listBranches({ repository: 'grp/proj' })).toEqual(['main']);
    });

    it('honours codePlugin and a codePlugin: prefix (stripped), without probing', async () => {
        const gitlab = host('gitlab');
        const github = host('github');
        const { svc, registry } = service([github, gitlab]);
        await svc.listBranches({ repository: 'g/p', codePlugin: 'gitlab' });
        await svc.listBranches({ repository: 'gitlab:g/p2' });
        expect(registry.enabledWith).not.toHaveBeenCalled();
        expect(gitlab.insight!.listBranches).toHaveBeenNthCalledWith(1, { repository: 'g/p', codePlugin: 'gitlab' });
        expect(gitlab.insight!.listBranches).toHaveBeenNthCalledWith(2, { repository: 'g/p2' });
        expect(github.insight!.listBranches).not.toHaveBeenCalled();
    });

    it('throws a readable error when no host knows the repository', async () => {
        const { svc } = service([host('github', { knows: false })]);
        await expect(svc.listPullRequests({ repository: 'x/y' })).rejects.toThrow(/No enabled code host knows the repository x\/y/);
        expect(await svc.explain({ repository: 'x/y' })).toMatch(/No enabled code host knows/);
    });

    it('returns empty/null for a host without insight, and explain says why', async () => {
        const { svc } = service([host('local', { insight: null })]);
        expect(await svc.listPullRequests({ repository: 'a/b', codePlugin: 'local' })).toEqual([]);
        expect(await svc.checksFor({ repository: 'a/b', codePlugin: 'local', ref: 'main' })).toBeNull();
        expect(await svc.explain({ repository: 'a/b', codePlugin: 'local' })).toMatch(/cannot list pull requests/);
    });
});

describe('InsightsService caching and timeouts', () => {
    it('caches a successful list for 20 s keyed by input', async () => {
        let t = 0;
        const github = host('github');
        const { svc } = service([github], () => t);
        await svc.listPullRequests({ repository: 'a/b', state: 'open' });
        await svc.listPullRequests({ repository: 'a/b', state: 'open' });
        expect(github.insight!.listPullRequests).toHaveBeenCalledTimes(1);
        await svc.listPullRequests({ repository: 'a/b', state: 'closed' });
        expect(github.insight!.listPullRequests).toHaveBeenCalledTimes(2);
        t = 20_001;
        await svc.listPullRequests({ repository: 'a/b', state: 'open' });
        expect(github.insight!.listPullRequests).toHaveBeenCalledTimes(3);
    });

    it('does not cache failures', async () => {
        const github = host('github');
        github.insight!.listPullRequests.mockRejectedValueOnce(new Error('boom')).mockResolvedValue([]);
        const { svc } = service([github]);
        await expect(svc.listPullRequests({ repository: 'a/b' })).rejects.toThrow('boom');
        await expect(svc.listPullRequests({ repository: 'a/b' })).resolves.toEqual([]);
    });

    it('gives up after 10 s', async () => {
        vi.useFakeTimers();
        const github = host('github');
        github.insight!.listPullRequests.mockReturnValue(new Promise(() => undefined));
        const { svc } = service([github]);
        const pending = svc.listPullRequests({ repository: 'a/b', codePlugin: 'github' });
        const assertion = expect(pending).rejects.toThrow(/did not answer within 10 seconds/);
        await vi.advanceTimersByTimeAsync(10_001);
        await assertion;
    });
});

describe('error text and controller shaping', () => {
    it('never leaks a token and explains refusals', () => {
        const text = describeInsightError(Object.assign(new Error('Bad credentials ghp_abcdefghijklmnopqrstuvwxyz0123456789'), { status: 401 }));
        expect(text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
        expect(text).toContain('refused');
        expect(describeInsightError(Object.assign(new Error('x'), { status: 404 }))).toMatch(/does not know/);
        expect(describeInsightError(new InsightError('plain'))).toBe('plain');
    });

    it('maps a throw to { items: [], error } and an empty answer to the explanation', async () => {
        const svc = { explain: vi.fn().mockResolvedValue('no insight') };
        const controller = new InsightsController(svc as never, {} as never, {} as never);
        const items = (controller as unknown as { items: (ref: unknown, load: () => Promise<unknown[]>) => Promise<unknown> }).items.bind(controller);
        expect(await items({ repository: 'a/b' }, async () => [1])).toEqual({ items: [1], error: null });
        expect(await items({ repository: 'a/b' }, async () => [])).toEqual({ items: [], error: 'no insight' });
        expect(await items({ repository: 'a/b' }, async () => {
            throw new Error('kaput');
        })).toEqual({ items: [], error: 'kaput' });
    });
});
