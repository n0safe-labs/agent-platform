import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { BotService } from './bot.service';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(over: { app?: any; repos?: any[]; installations?: any[]; octokit?: any } = {}) {
    const state = { app: over.app === undefined ? { id: 'a1', slug: 'atlas', name: 'Atlas', appId: '7', ownerLogin: 'me', assigneeLogin: null, assigneeGithubId: null } : over.app };
    const apps = {
        findCurrent: async () => state.app,
        setAssignee: vi.fn(async (_id: string, assignee: any) => {
            state.app = { ...state.app, assigneeLogin: assignee?.login ?? null, assigneeGithubId: assignee?.githubId ?? null };
            return state.app;
        }),
    };
    const repos = over.repos ?? [{ fullName: 'acme/app', installationId: 1 }, { fullName: 'acme/lib', installationId: 1 }];
    const repositories = { list: async () => repos, findByFullName: async (n: string) => repos.find((r) => r.fullName.toLowerCase() === n.toLowerCase()) ?? null };
    const github = {
        listInstallations: async () => over.installations ?? [{ installationId: 1, accountLogin: 'me', accountType: 'User' }],
        installationClient: async () => over.octokit,
    };
    const env = { get: (k: string) => ({ GITHUB_API_BASE: 'https://api.github.test', GITHUB_WEB_URL: 'https://github.test' } as Record<string, string>)[k] };
    const service = new BotService(env as never, github as never, apps as never, repositories as never);
    return { service, apps, state };
}

describe('BotService.checkName', () => {
    it('rejects invalid names without calling GitHub', async () => {
        const { service } = setup();
        const spy = vi.fn();
        service.fetchImpl = spy as never;
        expect(await service.checkName('no way')).toMatchObject({ ok: false });
        expect(spy).not.toHaveBeenCalled();
    });
    it('reports availability from GitHub (404 = free, 200 = taken, anything else = unknown)', async () => {
        const { service } = setup();
        service.fetchImpl = (async () => json({}, 404)) as never;
        expect(await service.checkName('Atlas')).toEqual({ ok: true, slug: 'atlas', available: true });
        service.fetchImpl = (async () => json({ slug: 'atlas' })) as never;
        expect(await service.checkName('Atlas')).toMatchObject({ ok: true, available: false, reason: expect.stringContaining('taken') });
        service.fetchImpl = (async () => json({}, 503)) as never;
        expect(await service.checkName('Atlas')).toEqual({ ok: true, slug: 'atlas' });
        service.fetchImpl = (async () => { throw new Error('offline'); }) as never;
        expect(await service.checkName('Atlas')).toEqual({ ok: true, slug: 'atlas' });
    });
});

describe('BotService.get / setAssignee', () => {
    it('returns the derived identity, or null before a bot exists', async () => {
        expect((await setup().service.get()).bot).toMatchObject({ handle: '@atlas', triggerLabel: 'atlas', triageLabel: 'atlas-review', assignee: null });
        expect(await setup({ app: null }).service.get()).toEqual({ bot: null, installUrl: null, installed: false });
    });

    it('links a machine user only after GitHub confirms the id is a regular user', async () => {
        const { service, apps } = setup();
        service.fetchImpl = (async () => json({ id: 55, login: 'atlas-helper', type: 'User' })) as never;
        const bot = await service.setAssignee(55);
        expect(bot.assignee).toEqual({ login: 'atlas-helper', id: 55 });
        expect(apps.setAssignee).toHaveBeenCalledWith('a1', { login: 'atlas-helper', githubId: 55 });
    });

    it('refuses organizations, bots, unknown ids and mismatching responses', async () => {
        const { service } = setup();
        for (const reply of [json({ id: 55, login: 'x', type: 'Organization' }), json({ id: 55, login: 'x', type: 'Bot' }), json({ id: 99, login: 'x', type: 'User' }), json({}, 404)]) {
            service.fetchImpl = (async () => reply.clone()) as never;
            await expect(service.setAssignee(55)).rejects.toBeInstanceOf(BadRequestException);
        }
    });

    it('clears the link with null', async () => {
        const { service } = setup({ app: { id: 'a1', slug: 'atlas', name: 'Atlas', appId: '7', assigneeLogin: 'x', assigneeGithubId: 5 } });
        expect((await service.setAssignee(null)).assignee).toBeNull();
    });

    it('fails clearly when no bot is registered', async () => {
        await expect(setup({ app: null }).service.setAssignee(1)).rejects.toThrow('No bot');
    });
});

describe('BotService pickers', () => {
    const octokit = (collaborators: Record<string, any[] | Error>) => ({
        paginate: async (_fn: unknown, { repo }: { repo: string }) => {
            const value = collaborators[repo];
            if (value instanceof Error) throw value;
            return value ?? [];
        },
        rest: { repos: { listCollaborators: () => undefined } },
    });

    it('aggregates collaborators across repositories, skips bots, dedupes, and survives a refused repository', async () => {
        const { service } = setup({
            octokit: octokit({
                app: [{ id: 1, login: 'zed', type: 'User', avatar_url: 'a' }, { id: 2, login: 'bot', type: 'Bot' }],
                lib: [{ id: 1, login: 'zed', type: 'User', avatar_url: 'a' }, { id: 3, login: 'amy', type: 'User', avatar_url: 'b' }],
            }),
            installations: [{ installationId: 1, accountLogin: 'me', accountType: 'User' }],
        });
        service.fetchImpl = (async () => json({ id: 9, login: 'me', avatar_url: 'c' })) as never;
        const people = await service.people();
        expect(people.map((p) => p.login)).toEqual(['amy', 'me', 'zed']);
        const refused = setup({ octokit: octokit({ app: new Error('403'), lib: [{ id: 3, login: 'amy', type: 'User' }] }), installations: [] });
        expect((await refused.service.people()).map((p) => p.login)).toEqual(['amy']);
    });

    it('verifies a person by id against GitHub before they can be allowed', async () => {
        const { service } = setup();
        service.fetchImpl = (async () => json({ id: 7, login: 'amy', type: 'User', avatar_url: 'x' })) as never;
        expect(await service.verifyPerson(7)).toEqual({ id: 7, login: 'amy', avatarUrl: 'x' });
        service.fetchImpl = (async () => json({ id: 8, login: 'amy', type: 'User' })) as never;
        await expect(service.verifyPerson(7)).rejects.toBeInstanceOf(BadRequestException);
        service.fetchImpl = (async () => json({ id: 7, login: 'org', type: 'Organization' })) as never;
        await expect(service.verifyPerson(7)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('lists open issues (never PRs) and open pull requests of an accessible repository only', async () => {
        const fake: any = {
            rest: {
                issues: { listForRepo: async () => ({ data: [{ number: 1, title: 'bug', html_url: 'u1', user: { login: 'a' }, updated_at: 't', labels: [{ name: 'bug' }, 'ui'], body: 'It breaks' }, { number: 2, title: 'a pr', pull_request: {}, html_url: 'u2', updated_at: 't', labels: [] }] }) },
                pulls: { list: async () => ({ data: [{ number: 5, title: 'feat', html_url: 'u5', user: { login: 'b' }, updated_at: 't', labels: [{ name: 'enhancement' }], body: null }] }) },
            },
        };
        const { service } = setup({ octokit: fake });
        const issues = await service.workItems('acme/app', 'issue');
        expect(issues.map((i) => i.number)).toEqual([1]);
        expect(issues[0]).toMatchObject({ labels: ['bug', 'ui'], body: 'It breaks' });
        expect(await service.workItems('acme/app', 'pull_request')).toEqual([{ number: 5, title: 'feat', url: 'u5', author: 'b', updatedAt: 't', kind: 'pull_request', labels: ['enhancement'], body: '' }]);
        await expect(service.workItems('evil/other', 'issue')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('creates the bot labels once and leaves existing ones alone', async () => {
        const created: string[] = [];
        const fake: any = { rest: { issues: { createLabel: async ({ name }: any) => { if (name === 'atlas-review') throw Object.assign(new Error('exists'), { status: 422 }); created.push(name); } } } };
        const { service } = setup({ octokit: fake });
        expect(await service.ensureLabels('acme/app')).toEqual({ created: ['atlas'], existing: ['atlas-review'] });
        expect(created).toEqual(['atlas']);
        const failing: any = { rest: { issues: { createLabel: async () => { throw Object.assign(new Error('boom'), { status: 500 }); } } } };
        await expect(setup({ octokit: failing }).service.ensureLabels('acme/app')).rejects.toThrow('boom');
        expect(await setup({ app: null }).service.ensureLabels('acme/app')).toEqual({ created: [], existing: [] });
    });
});

describe('BotService directory (labels, branches, projects)', () => {
    it('lists labels and branches of an accessible repository only', async () => {
        const fake: any = {
            paginate: async (fn: string) => (fn === 'labels' ? [{ name: 'zeta' }, { name: 'alpha' }] : [{ name: 'main' }, { name: 'dev' }]),
            rest: { issues: { listLabelsForRepo: 'labels' }, repos: { listBranches: 'branches' } },
        };
        const { service } = setup({ octokit: fake });
        expect(await service.listLabels('acme/app')).toEqual(['alpha', 'zeta']);
        expect(await service.listBranches('acme/app')).toEqual(['main', 'dev']);
        await expect(service.listLabels('evil/other')).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.listBranches('evil/other')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('lists projects per installed account, skipping accounts GitHub refuses', async () => {
        const calls: string[] = [];
        const fake: any = {
            graphql: async (query: string, vars: { login: string }) => {
                calls.push(`${query.includes('organization(') ? 'org' : 'user'}:${vars.login}`);
                if (vars.login === 'denied') throw new Error('Resource not accessible');
                return { owner: { projectsV2: { nodes: [{ id: `P_${vars.login}`, title: `Board ${vars.login}`, url: `u/${vars.login}` }, null] } } };
            },
        };
        const { service } = setup({
            octokit: fake,
            installations: [
                { installationId: 1, accountLogin: 'acme', accountType: 'Organization' },
                { installationId: 1, accountLogin: 'me', accountType: 'User' },
                { installationId: 1, accountLogin: 'denied', accountType: 'Organization' },
            ],
        });
        expect(await service.listProjects()).toEqual([
            { id: 'P_acme', title: 'Board acme', url: 'u/acme', owner: 'acme' },
            { id: 'P_me', title: 'Board me', url: 'u/me', owner: 'me' },
        ]);
        expect(calls).toEqual(['org:acme', 'user:me', 'org:denied']);
    });

    it('resolves the projects an issue or PR belongs to, and answers "none" on any failure', async () => {
        const seen: string[] = [];
        const fake: any = {
            graphql: async (query: string) => {
                seen.push(query.includes('pullRequest(') ? 'pr' : 'issue');
                return { repository: { item: { projectItems: { nodes: [{ project: { id: 'P1', title: 'Roadmap', url: 'u', owner: { login: 'acme' } } }, null] } } } };
            },
        };
        const { service } = setup({ octokit: fake });
        expect(await service.projectsOfItem('acme/app', 4, 'issue')).toEqual([{ id: 'P1', title: 'Roadmap', url: 'u', owner: 'acme' }]);
        await service.projectsOfItem('acme/app', 4, 'pull_request');
        expect(seen).toEqual(['issue', 'pr']);
        expect(await setup({ octokit: { graphql: async () => { throw new Error('no'); } } }).service.projectsOfItem('acme/app', 1, 'issue')).toEqual([]);
        expect(await service.projectsOfItem('evil/other', 1, 'issue')).toEqual([]); // unreachable repo: none, not an error
    });

    it('uses the speaking account for the bot identity when one is connected', async () => {
        const { service } = setup();
        service.speaker = async () => ({ login: 'atlas-voice', id: 88 });
        const { bot } = await service.get();
        expect(bot).toMatchObject({ speaksAs: 'account', handle: '@atlas-voice', assignee: { login: 'atlas-voice', id: 88 } });
    });
});
