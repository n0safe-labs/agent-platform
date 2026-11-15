import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PluginContext } from '@agent-platform/plugin-sdk';
import { GitHubUnavailableError } from './github-app.service';
import { GithubPlatformPlugin } from './github.plugin';

const app = { id: 'row', appId: '4242', slug: 'atlas', name: 'Atlas', ownerLogin: 'acme', assigneeLogin: null, assigneeGithubId: null, htmlUrl: 'https://github.com/apps/atlas' };
const ctx = {
    pluginId: 'github',
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    config: {},
    secret: () => undefined,
    urls: { api: 'http://localhost:3005', web: 'http://localhost:3000', publicApi: 'https://bot.example.com' },
    notify: vi.fn(),
} as unknown as PluginContext;

function plugin(github: Record<string, unknown>) {
    const apps = { findCurrent: vi.fn().mockResolvedValue(app) };
    const speaker = { get: vi.fn().mockResolvedValue(null) };
    return new GithubPlatformPlugin({} as never, github as never, {} as never, apps as never, {} as never, speaker as never, {} as never, {} as never);
}

describe('GitHub plugin: connecting an existing App', () => {
    const values = { appId: '4242', privateKey: 'pem', webhookSecret: 's' };

    it('offers the form and tells the operator what to set on the App, using this server\'s URLs', async () => {
        const connect = plugin({}).connect!;
        expect(connect.fields.filter((field) => field.type !== 'toggle' && field.required).map((field) => field.key)).toEqual(['appId', 'privateKey']); // the webhook secret is optional: the platform creates one
        const text = (await connect.instructions(ctx)).join('\n');
        expect(text).toContain('https://bot.example.com/webhooks/github');
        expect(text).toContain('http://localhost:3005/plugins/github/installed');
        expect(text).toContain('issue_comment');
        expect(text).toContain('contents: write');
    });

    it('stores, syncs what is already installed, and returns the bot with the warnings', async () => {
        const github = { connectExisting: vi.fn().mockResolvedValue({ app, warnings: ['one thing to fix'] }), syncInstallations: vi.fn().mockResolvedValue({ installations: 1, repositories: 3 }) };
        const result = await plugin(github).connect!.submit(ctx, values);
        expect(github.connectExisting).toHaveBeenCalledWith({ appId: '4242', privateKey: 'pem', webhookSecret: 's', clientId: undefined, clientSecret: undefined });
        expect(github.syncInstallations).toHaveBeenCalled();
        expect(result.warnings).toEqual(['one thing to fix']);
        expect(result.bot).toMatchObject({ slug: 'atlas', handle: '@atlas' });
        expect(ctx.notify).toHaveBeenCalledWith('bot');
    });

    it('still succeeds when the first sync fails', async () => {
        const github = { connectExisting: vi.fn().mockResolvedValue({ app, warnings: [] }), syncInstallations: vi.fn().mockRejectedValue(new Error('rate limited')) };
        await expect(plugin(github).connect!.submit(ctx, values)).resolves.toMatchObject({ warnings: [] });
    });

    it('its connect form is a short path: every step names real fields, no field is in two steps, and the required ones are not hidden as optional', () => {
        const connect = plugin({}).connect!;
        const keys = new Set(connect.fields.map((field) => field.key));
        const grouped = (connect.groups ?? []).flatMap((group) => group.keys);
        expect(grouped.every((key) => keys.has(key))).toBe(true);
        expect(new Set(grouped).size).toBe(grouped.length);
        for (const group of connect.groups ?? []) {
            expect(group.title.length).toBeGreaterThan(0);
            if (group.optional) expect(group.keys.some((key) => connect.fields.find((field) => field.key === key && 'required' in field && field.required))).toBe(false);
        }
        // Every required field is reachable in a step that is open by default.
        const open = (connect.groups ?? []).filter((group) => !group.optional).flatMap((group) => group.keys);
        for (const field of connect.fields) if ('required' in field && field.required) expect(open).toContain(field.key);
    });

    it('the webhook secret is optional and the instructions say the platform sets it', async () => {
        const connect = plugin({}).connect!;
        expect(connect.fields.find((field) => field.key === 'webhookSecret')).not.toHaveProperty('required');
        expect((await connect.instructions(ctx)).join('\n')).toContain('leave the secret field below empty');
        const github = { connectExisting: vi.fn().mockResolvedValue({ app, warnings: [] }), syncInstallations: vi.fn().mockResolvedValue({ installations: 1, repositories: 1 }) };
        await plugin(github).connect!.submit(ctx, { appId: '4242', privateKey: 'pem' });
        expect(github.connectExisting).toHaveBeenCalledWith(expect.objectContaining({ webhookSecret: '' }));
    });

    it('lookup pre-fills the App id for a public App and points at its settings page', async () => {
        const github = { lookupApp: vi.fn().mockResolvedValue({ found: true, slug: 'atlas', appId: '4242', name: 'Atlas', ownerLogin: 'acme', settingsUrl: 'https://github.com/settings/apps/atlas' }), githubWebUrl: () => 'https://github.com' };
        const result = await plugin(github).connect!.lookup!(ctx, 'https://github.com/apps/atlas');
        expect(result.values).toEqual({ appId: '4242' });
        expect(result.summary).toContain('App ID 4242');
        expect(result.links).toEqual([{ label: 'Open its settings: generate the private key', url: 'https://github.com/settings/apps/atlas' }]);
    });

    it('lookup of a private App says so honestly instead of failing, and bad input is a readable 400', async () => {
        const github = { lookupApp: vi.fn().mockResolvedValue({ found: false, slug: 'atlas', settingsUrl: 'https://github.com/settings/apps/atlas' }) };
        const result = await plugin(github).connect!.lookup!(ctx, 'atlas');
        expect(result.values).toEqual({});
        expect(result.summary).toContain('private Apps never are');
        expect(result.links[0].url).toBe('https://github.com/settings/apps/atlas');
        github.lookupApp.mockRejectedValue(new GitHubUnavailableError('Enter the App\'s name'));
        await expect(plugin(github).connect!.lookup!(ctx, '???')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('offers a standing link to the operator\'s own list of Apps', () => {
        expect(plugin({ githubWebUrl: () => 'https://github.com/' }).connect!.links!(ctx)).toEqual([{ label: 'Your GitHub Apps', url: 'https://github.com/settings/apps' }]);
    });

    it('turns a refused connection into a readable 400, not a 500', async () => {
        const github = { connectExisting: vi.fn().mockRejectedValue(new GitHubUnavailableError('GitHub rejected this App ID and private key.')) };
        await expect(plugin(github).connect!.submit(ctx, values)).rejects.toThrow(BadRequestException);
        await expect(plugin(github).connect!.submit(ctx, values)).rejects.toThrow('rejected this App ID');
    });
});

describe('GitHub plugin: replacing the key of the connected App', () => {
    it('explains that generating the key is a click on GitHub, and links to the App\'s own settings page', async () => {
        const github = { lookupApp: vi.fn().mockResolvedValue({ found: true, slug: 'atlas', settingsUrl: 'https://github.com/organizations/acme/settings/apps/atlas' }), githubWebUrl: () => 'https://github.com' };
        const rotate = plugin(github).rotate!;
        expect(rotate.fields.map((field) => field.key)).toEqual(['privateKey']);
        expect((await rotate.instructions(ctx)).join('\n')).toContain('Generate a private key');
        expect(await rotate.links(ctx)).toEqual([{ label: 'Open the App\'s settings on GitHub', url: 'https://github.com/organizations/acme/settings/apps/atlas' }]);
    });

    it('falls back to the personal settings page when GitHub will not describe a private App', async () => {
        const github = { lookupApp: vi.fn().mockRejectedValue(new Error('down')), githubWebUrl: () => 'https://github.com' };
        expect((await plugin(github).rotate!.links(ctx))[0].url).toBe('https://github.com/settings/apps/atlas');
    });

    it('replaces the key, re-reads the installations with it and returns the bot', async () => {
        const github = { replacePrivateKey: vi.fn().mockResolvedValue({ app, warnings: ['one thing'] }), syncInstallations: vi.fn().mockResolvedValue({ installations: 1, repositories: 3 }) };
        const result = await plugin(github).rotate!.submit(ctx, { privateKey: 'pem' });
        expect(github.replacePrivateKey).toHaveBeenCalledWith('pem');
        expect(github.syncInstallations).toHaveBeenCalled();
        expect(result).toMatchObject({ bot: { slug: 'atlas' }, warnings: ['one thing'] });
    });

    it('says so when the new key was saved but does not work for the installations', async () => {
        const github = { replacePrivateKey: vi.fn().mockResolvedValue({ app, warnings: [] }), syncInstallations: vi.fn().mockRejectedValue(new Error('bad credentials')) };
        const result = await plugin(github).rotate!.submit(ctx, { privateKey: 'pem' });
        expect(result.warnings.join('\n')).toContain('reading the installations with it failed');
    });

    it('a wrong file is a readable 400 and nothing else happens', async () => {
        const github = { replacePrivateKey: vi.fn().mockRejectedValue(new GitHubUnavailableError('GitHub rejected this App ID and private key.')), syncInstallations: vi.fn() };
        await expect(plugin(github).rotate!.submit(ctx, { privateKey: 'x' })).rejects.toThrow(BadRequestException);
        expect(github.syncInstallations).not.toHaveBeenCalled();
    });
});
