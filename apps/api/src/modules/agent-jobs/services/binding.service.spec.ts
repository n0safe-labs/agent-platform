import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseManifest } from '@agent-platform/plugin-sdk';
import { BindingService } from './binding.service';

const platform = (id: string, provides: Array<'work-source' | 'code-host'>) =>
    ({ manifest: parseManifest({ id, kind: 'platform', provides, name: id.toUpperCase(), description: 'd', version: '1', sdk: 2 }) }) as never;

function setup(repositories: Array<{ fullName: string }> | Error = [{ fullName: 'acme/app' }, { fullName: 'acme/lib' }]) {
    const rows: any[] = [];
    const repo = {
        find: vi.fn(async (source: string, scope: string) => rows.find((row) => row.sourcePlugin === source && row.sourceScope === scope) ?? null),
        list: vi.fn(async () => rows),
        upsert: vi.fn(async (values: any) => {
            const row = { id: `b${rows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...values };
            rows.push(row);
            return row;
        }),
        remove: vi.fn(async () => true),
    };
    const plugins: Record<string, unknown> = { github: platform('github', ['work-source', 'code-host']), jira: platform('jira', ['work-source']), gitlab: platform('gitlab', ['code-host']), disabledgit: platform('disabledgit', ['code-host']) };
    const registry = {
        get: (id: string) => (plugins[id] ? { plugin: plugins[id], source: 'builtin' } : undefined),
        codeHost: vi.fn(async (id: string) => {
            if (id === 'disabledgit') throw new Error('The platform plugin "disabledgit" is disabled');
            if (!plugins[id] || id === 'jira') throw new Error(`"${id}" does not host code`);
            return {
                plugin: plugins[id],
                facet: { listRepositories: async () => { if (repositories instanceof Error) throw repositories; return repositories; } },
                ctx: {},
            };
        }),
    };
    return { service: new BindingService(repo as never, registry as never), repo, rows, registry };
}

describe('BindingService.resolve', () => {
    let ctx: ReturnType<typeof setup>;
    beforeEach(() => (ctx = setup()));

    it('a GitHub repository is its own code repository: no binding needed', async () => {
        expect(await ctx.service.resolve('github', 'acme/app')).toEqual({ ok: true, target: { codePlugin: 'github', repository: 'acme/app', baseBranch: null, via: 'same-platform' } });
    });

    it('a Jira project has no code of its own: without a binding it is refused with a reason', async () => {
        const result = await ctx.service.resolve('jira', 'PROJ');
        expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('bind it to one') });
    });

    it('a binding sends a Jira project to a repository on another platform, with its base branch', async () => {
        await ctx.service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', codeRepository: 'acme/app', baseBranch: ' develop ', enabled: true }, 'me');
        expect(await ctx.service.resolve('jira', 'PROJ')).toEqual({ ok: true, target: { codePlugin: 'github', repository: 'acme/app', baseBranch: 'develop', via: 'binding' } });
    });

    it('a binding also works for a GitHub repo whose issues are applied against a different repo', async () => {
        await ctx.service.save({ sourcePlugin: 'github', sourceScope: 'acme/tracker', codePlugin: 'github', codeRepository: 'acme/app', enabled: true }, 'me');
        expect(await ctx.service.resolve('github', 'acme/tracker')).toMatchObject({ ok: true, target: { repository: 'acme/app', via: 'binding' } });
        // A binding wins over "the platform hosts its own code".
        expect(await ctx.service.resolve('github', 'acme/app')).toMatchObject({ target: { via: 'same-platform' } });
    });

    it('a code-only platform is a valid target for a ticket platform', async () => {
        await ctx.service.save({ sourcePlugin: 'jira', sourceScope: 'OPS', codePlugin: 'gitlab', codeRepository: 'acme/app', enabled: true }, 'me');
        expect(await ctx.service.resolve('jira', 'OPS')).toMatchObject({ ok: true, target: { codePlugin: 'gitlab' } });
    });

    it('a turned-off binding, or one whose code platform went away, refuses with a reason (never a silent fallback)', async () => {
        await ctx.service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', codeRepository: 'acme/app', enabled: false }, 'me');
        expect(await ctx.service.resolve('jira', 'PROJ')).toMatchObject({ ok: false, reason: expect.stringContaining('turned off') });
        ctx.rows.length = 0;
        ctx.rows.push({ sourcePlugin: 'jira', sourceScope: 'OPS', codePlugin: 'disabledgit', codeRepository: 'x/y', baseBranch: null, enabled: true });
        expect(await ctx.service.resolve('jira', 'OPS')).toMatchObject({ ok: false, reason: expect.stringContaining('“disabledgit”') });
    });

    it('an unknown source platform is not assumed to host code', async () => {
        expect(await ctx.service.resolve('mystery', 'x')).toMatchObject({ ok: false });
    });
});

describe('BindingService.save', () => {
    it('only a source of work can be bound, and only to a code platform', async () => {
        const { service, repo } = setup();
        await expect(service.save({ sourcePlugin: 'gitlab', sourceScope: 'x', codePlugin: 'github', codeRepository: 'acme/app', enabled: true }, 'me')).rejects.toThrow('not a source of work');
        await expect(service.save({ sourcePlugin: 'nope', sourceScope: 'x', codePlugin: 'github', codeRepository: 'acme/app', enabled: true }, 'me')).rejects.toThrow('not a source of work');
        await expect(service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'jira', codeRepository: 'acme/app', enabled: true }, 'me')).rejects.toThrow('does not host code');
        await expect(service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'disabledgit', codeRepository: 'acme/app', enabled: true }, 'me')).rejects.toBeInstanceOf(BadRequestException);
        expect(repo.upsert).not.toHaveBeenCalled();
    });

    it('the repository must be one the bot can reach (no typos, no strangers)', async () => {
        const { service, repo } = setup();
        await expect(service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', codeRepository: 'evil/other', enabled: true }, 'me')).rejects.toThrow('not accessible to the bot on GITHUB');
        // Case-insensitive, like the hosts themselves.
        await service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', codeRepository: 'ACME/App', enabled: true }, 'me');
        expect(repo.upsert).toHaveBeenCalledTimes(1);
    });

    it('a platform that cannot list its repositories is trusted (the first job reports precisely)', async () => {
        const { service, repo } = setup(new Error('rate limited'));
        await service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', codeRepository: 'acme/anything', enabled: true }, 'me');
        expect(repo.upsert).toHaveBeenCalled();
    });

    it('records who made the change and clears an empty base branch', async () => {
        const { service, repo } = setup();
        await service.save({ sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', codeRepository: 'acme/app', baseBranch: '  ', enabled: true }, 'admin@x');
        expect(repo.upsert).toHaveBeenCalledWith(expect.objectContaining({ baseBranch: null, updatedBy: 'admin@x' }));
    });
});
