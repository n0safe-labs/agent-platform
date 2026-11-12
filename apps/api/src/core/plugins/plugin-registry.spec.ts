import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseManifest } from '@agent-platform/plugin-sdk';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { loadExternalPlugins } from './plugin-loader';
import { PluginConfigService } from './plugin-config.service';
import { NoPlatformError, PluginRegistry } from './plugin-registry.service';

const provider = (id: string, extra: Record<string, unknown> = {}) => ({
    manifest: parseManifest({ id, kind: 'agent-provider', name: id, description: 'd', version: '1', sdk: 2 }),
    check: async () => ({ ready: true }),
    models: async () => [],
    prepare: async () => ({ runtime: 'native-agent', hostProvider: 'x', env: {} }),
    ...extra,
}) as never;

/** A platform that provides what `provides` says, with minimal facets. */
const platform = (id: string, provides: Array<'work-source' | 'code-host'> = ['work-source', 'code-host'], extra: Record<string, unknown> = {}) => ({
    manifest: parseManifest({ id, kind: 'platform', provides, name: id, description: 'd', version: '1', sdk: 2 }),
    getBot: async () => null, status: async () => ({}), sync: async () => ({}), handleHttp: async () => ({}),
    ...(provides.includes('work-source')
        ? { workSource: { gateway: {}, handleWebhook: async () => [], listScopes: async () => [], listPeople: async () => [], listWorkItems: async () => [], listLabels: async () => [] } }
        : {}),
    ...(provides.includes('code-host') ? { codeHost: { gateway: {}, listRepositories: async () => [], listBranches: async () => [] } } : {}),
    ...extra,
}) as never;

function setup(env: Record<string, string> = {}) {
    const rows = new Map<string, any>();
    const storage = { find: async (id: string) => rows.get(id) ?? null, list: async () => [], upsert: async (id: string, v: any) => { rows.set(id, { enabled: true, values: {}, secretsEnc: {}, ...rows.get(id), ...v }); return rows.get(id); }, kvGet: async () => null, kvSet: async () => undefined, kvDelete: async () => undefined };
    const envService = { get: (key: string) => ({ API_PORT: 3005, WEB_URL: 'http://localhost:3000', AUTH_BASE_URL: '', PUBLIC_API_URL: '', ACTIVE_CODE_HOST: '', AGENT_REPOSITORY_GATEWAY: 'github', ...env } as Record<string, unknown>)[key] };
    const configs = new PluginConfigService(storage as never);
    const events = new PlatformEventsService();
    return { registry: new PluginRegistry(envService as never, configs, events), configs, events };
}

describe('PluginRegistry', () => {
    it('registers plugins and refuses duplicate ids, unknown shapes and missing methods', () => {
        const { registry } = setup();
        registry.register(provider('aa'), 'builtin');
        expect(registry.list().map((e) => e.plugin.manifest.id)).toEqual(['aa']);
        expect(() => registry.register(provider('aa'), 'external')).toThrow('already registered');
        expect(() => registry.register(provider('bb', { prepare: undefined }), 'external')).toThrow('does not implement "prepare"');
        expect(() => registry.register({ manifest: { id: 'Bad' } } as never, 'external')).toThrow();
        expect(registry.list('platform')).toEqual([]);
    });

    it('platforms start disabled and are enabled when needed; there is no primary one', async () => {
        const { registry, configs } = setup();
        registry.register(platform('github'), 'builtin');
        registry.register(platform('gitlab'), 'builtin');
        expect(await registry.isEnabled('github')).toBe(false);
        await expect(registry.platform('github')).rejects.toThrow('disabled');
        await expect(registry.defaultPlatformId()).rejects.toBeInstanceOf(NoPlatformError);

        await configs.setEnabled(registry.get('gitlab')!.plugin.manifest, true, 'a');
        expect(await registry.defaultPlatformId()).toBe('gitlab');
        await configs.setEnabled(registry.get('github')!.plugin.manifest, true, 'a');
        // Both on: a call that names none gets the first with the capability; nothing is "primary".
        expect(await registry.defaultPlatformId('work-source')).toBe('github');
        await configs.setEnabled(registry.get('github')!.plugin.manifest, false, 'a');
        expect(await registry.defaultPlatformId('code-host')).toBe('gitlab');
    });

    it('PLATFORMS_ENABLED starts the named platforms on, and a stored choice always wins', async () => {
        process.env.PLATFORMS_ENABLED = 'github, jira';
        try {
            const { registry, configs } = setup();
            registry.register(platform('github'), 'builtin');
            registry.register(platform('gitlab'), 'builtin');
            expect(await registry.isEnabled('github')).toBe(true);
            expect(await registry.isEnabled('gitlab')).toBe(false);
            await configs.setEnabled(registry.get('github')!.plugin.manifest, false, 'a');
            expect(await registry.isEnabled('github')).toBe(false);
        } finally {
            delete process.env.PLATFORMS_ENABLED;
        }
    });

    it('lists only enabled platforms whose sign-in page can really be built', async () => {
        const { registry, configs } = setup();
        const signing = (id: string, usable: boolean, bot = true) => ({
            ...(platform(id) as object),
            getBot: async () => (bot ? { name: id } : null),
            signIn: { authorizeUrl: async () => (usable ? `https://${id}/auth` : null), identityFromCode: async () => ({ id: 1, login: 'x' }) },
        });
        registry.register(signing('github', true) as never, 'builtin');
        registry.register(signing('gitlab', false) as never, 'builtin'); // no OAuth app configured
        registry.register(signing('gitea', true, false) as never, 'builtin'); // no bot yet
        registry.register(platform('jira', ['work-source']), 'builtin'); // cannot sign anyone in
        for (const id of ['github', 'gitlab', 'gitea', 'jira']) await configs.setEnabled(registry.get(id)!.plugin.manifest, true, 'a');
        expect((await registry.signInOptions('http://cb')).map((o) => o.plugin.manifest.id)).toEqual(['github']);
        await configs.setEnabled(registry.get('github')!.plugin.manifest, false, 'a');
        expect(await registry.signInOptions('http://cb')).toEqual([]);
    });

    it('serves each capability separately: a source of work is not a code host and the reverse', async () => {
        const { registry, configs } = setup();
        registry.register(platform('both'), 'builtin');
        registry.register(platform('tickets', ['work-source']), 'builtin');
        registry.register(platform('gitonly', ['code-host']), 'builtin');
        for (const id of ['both', 'tickets', 'gitonly']) await configs.setEnabled(registry.get(id)!.plugin.manifest, true, 'a');

        expect((await registry.workSource('both')).facet).toBeDefined();
        expect((await registry.codeHost('both')).facet).toBeDefined();
        expect((await registry.workSource('tickets')).facet).toBeDefined();
        await expect(registry.codeHost('tickets')).rejects.toThrow('does not host code');
        expect((await registry.codeHost('gitonly')).facet).toBeDefined();
        await expect(registry.workSource('gitonly')).rejects.toThrow('cannot be used as a source of work');
        await expect(registry.workSource('nope')).rejects.toBeInstanceOf(NoPlatformError);

        expect((await registry.enabledWith('work-source')).map((entry) => entry.plugin.manifest.id).sort()).toEqual(['both', 'tickets']);
        expect((await registry.enabledWith('code-host')).map((entry) => entry.plugin.manifest.id).sort()).toEqual(['both', 'gitonly']);
    });

    it('a disabled platform stops serving every capability', async () => {
        const { registry, configs } = setup();
        registry.register(platform('both'), 'builtin');
        await configs.setEnabled(registry.get('both')!.plugin.manifest, false, 'a');
        await expect(registry.workSource('both')).rejects.toThrow('disabled');
        await expect(registry.codeHost('both')).rejects.toThrow('disabled');
        expect(await registry.enabledWith('work-source')).toEqual([]);
    });

    it('refuses a platform whose facets do not match what it promises', () => {
        const { registry } = setup();
        const lying = { ...(platform('liar', ['work-source']) as object), workSource: undefined };
        expect(() => registry.register(lying as never, 'external')).toThrow('has no "workSource" facet');
        const incomplete = platform('half', ['code-host']) as unknown as { codeHost: Record<string, unknown> };
        incomplete.codeHost.listBranches = undefined;
        expect(() => registry.register(incomplete as never, 'external')).toThrow('does not implement "codeHost.listBranches"');
        expect(() => registry.register(platform('nohooks', ['work-source'], { handleHttp: undefined }), 'external')).toThrow('does not implement "handleHttp"');
    });

    it('built-in plugins cannot be unregistered, installed ones can', () => {
        const { registry } = setup();
        registry.register(platform('core'), 'builtin');
        registry.register(platform('addon', ['work-source']), 'external', '/plugins/addon');
        expect(() => registry.unregister('core')).toThrow('built in');
        expect(registry.unregister('addon')?.path).toBe('/plugins/addon');
        expect(registry.get('addon')).toBeUndefined();
    });

    it('lists only enabled providers for policies', async () => {
        const { registry, configs } = setup();
        registry.register(provider('one'), 'builtin');
        registry.register(provider('two'), 'builtin');
        await configs.setEnabled(registry.get('two')!.plugin.manifest, false, 'a');
        expect((await registry.enabledProviders()).map((p) => p.manifest.id)).toEqual(['one']);
        await expect(registry.agentProvider('two')).rejects.toThrow('disabled');
        await expect(registry.agentProvider('nope')).rejects.toThrow('Unknown');
    });

    it('resolves a stored provider name through the aliases its own manifest declares', async () => {
        const { registry } = setup();
        const named = (id: string, aliases: string[], extra: Record<string, unknown> = {}) => ({
            ...(provider(id, extra) as object),
            manifest: parseManifest({ id, kind: 'agent-provider', name: id, description: 'd', version: '1', sdk: 2, aliases }),
        }) as never;
        registry.register(named('copilot-cli', ['copilot', 'copilotcli']), 'builtin');
        registry.register(named('9router', []), 'builtin');

        // The plugin id always wins, an alias resolves to it, anything else is returned unchanged.
        expect(registry.resolveProviderId('copilot-cli')).toBe('copilot-cli');
        expect(registry.resolveProviderId('copilotcli')).toBe('copilot-cli');
        expect(registry.resolveProviderId('9router')).toBe('9router');
        expect(registry.resolveProviderId('gone')).toBe('gone');
        expect((await registry.agentProvider('copilot')).plugin.manifest.id).toBe('copilot-cli');
    });

    it('refuses two providers claiming the same alias, and aliases on a non-provider', () => {
        const { registry } = setup();
        registry.register({ ...(provider('first') as object), manifest: parseManifest({ id: 'first', kind: 'agent-provider', name: 'f', description: 'd', version: '1', sdk: 2, aliases: ['legacy'] }) } as never, 'builtin');
        expect(() => registry.register({ ...(provider('second') as object), manifest: parseManifest({ id: 'second', kind: 'agent-provider', name: 's', description: 'd', version: '1', sdk: 2, aliases: ['legacy'] }) } as never, 'external')).toThrow('already used by "first"');
        expect(() => registry.register({ ...(provider('third') as object), manifest: { ...parseManifest({ id: 'third', kind: 'agent-provider', name: 't', description: 'd', version: '1', sdk: 2 }), aliases: ['third'] } } as never, 'external')).toThrow('cannot alias its own id');
    });

    it('builds a context with resolved config, urls and a working notify()', async () => {
        const { registry, events } = setup({ PUBLIC_API_URL: 'https://tunnel.example.com/' });
        registry.register(provider('one'), 'builtin');
        const seen: string[] = [];
        events.subscribe((e) => seen.push(`${e.topic}:${e.detail}`));
        const ctx = await registry.context('one');
        expect(ctx.urls).toEqual({ api: 'http://localhost:3005', web: 'http://localhost:3000', publicApi: 'https://tunnel.example.com' });
        ctx.notify('plugins');
        expect(seen).toEqual(['plugins:one']);
    });
});

describe('loadExternalPlugins', () => {
    const dirs: string[] = [];
    afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

    function pluginsDir(files: Record<string, string>): string {
        const root = mkdtempSync(join(tmpdir(), 'plugins-'));
        dirs.push(root);
        for (const [path, content] of Object.entries(files)) {
            mkdirSync(join(root, path, '..'), { recursive: true });
            writeFileSync(join(root, path), content);
        }
        return root;
    }
    const good = (id: string) => `export default { manifest: { id: '${id}', kind: 'agent-provider', name: '${id}', description: 'd', version: '1', sdk: 2 }, check: async () => ({ ready: true }), models: async () => [], prepare: async () => ({ runtime: 'native-agent', hostProvider: 'x', env: {} }) };`;

    it('loads valid plugins (object or factory exports) and reports broken ones without failing', async () => {
        const dir = pluginsDir({
            'alpha/index.mjs': good('alpha'),
            'beta/index.mjs': `const p = ${good('beta').replace('export default ', '')}\nexport default () => p;`,
            'broken-manifest/index.mjs': `export default { manifest: { id: 'Bad Id' } };`,
            'no-default/index.mjs': `export const x = 1;`,
            'throws/index.mjs': `throw new Error('boom at import');`,
            'empty/readme.txt': 'nothing here',
            'file-not-folder.txt': 'ignored',
        });
        const result = await loadExternalPlugins(dir);
        expect(result.loaded.map((l) => l.plugin.manifest.id)).toEqual(['alpha', 'beta']);
        const errorFor = (folder: string) => result.errors.find((e) => e.source.includes(`/${folder}`))?.error ?? '';
        const errors = { 'broken-manifest': errorFor('broken-manifest'), 'no-default': errorFor('no-default'), throws: errorFor('throws'), empty: errorFor('empty') };
        expect(errors['broken-manifest']).toContain('Invalid plugin manifest');
        expect(errors['no-default']).toContain('does not default-export a plugin');
        expect(errors['throws']).toContain('boom at import');
        expect(errors['empty']).toContain('No index.mjs');
    });

    it('reports a missing directory instead of throwing', async () => {
        const result = await loadExternalPlugins(join(tmpdir(), 'definitely-not-here-xyz'));
        expect(result.loaded).toEqual([]);
        expect(result.errors[0].error).toContain('does not exist');
    });

    it('a loaded external plugin registers like any other', async () => {
        const dir = pluginsDir({ 'gamma/index.mjs': good('gamma') });
        const { loaded } = await loadExternalPlugins(dir);
        const { registry } = setup();
        registry.register(loaded[0].plugin, 'external');
        expect(registry.get('gamma')?.source).toBe('external');
    });
});
