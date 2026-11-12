import { createHash } from 'crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PluginConfigService } from './plugin-config.service';
import { PluginInstallerService } from './plugin-installer.service';
import { PluginRegistry } from './plugin-registry.service';

const PLUGIN = (id: string, marker = 'MARKER') => `
globalThis.${marker} = (globalThis.${marker} ?? 0) + 1;
export default {
  manifest: { id: '${id}', kind: 'notifier', name: '${id}', description: 'test', version: '1.0.0', sdk: 2, config: [] },
  check: async () => ({ ready: true }),
  notify: async () => {},
};
`;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

describe('PluginInstallerService', () => {
    let dir: string;
    const rows = new Map<string, any>();

    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'plugins-')); rows.clear(); });
    afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllGlobals(); });

    function setup(overrides: Record<string, unknown> = {}) {
        const storage = { find: async (id: string) => rows.get(id) ?? null, list: async () => [], upsert: async (id: string, v: any) => { rows.set(id, { enabled: true, values: {}, secretsEnc: {}, ...rows.get(id), ...v }); }, kvGet: async () => null, kvSet: async () => undefined, kvDelete: async () => undefined };
        const values: Record<string, unknown> = { PLUGINS_DIR: dir, PLUGINS_INSTALL_ENABLED: true, WEB_URL: 'http://x', API_PORT: 1, AUTH_BASE_URL: '', PUBLIC_API_URL: '', ACTIVE_CODE_HOST: '', AGENT_REPOSITORY_GATEWAY: 'github', ...overrides };
        const env = { get: (key: string) => values[key] };
        const configs = new PluginConfigService(storage as never);
        const events = new PlatformEventsService();
        const registry = new PluginRegistry(env as never, configs, events);
        return { installer: new PluginInstallerService(env as never, registry, configs, events), registry, configs };
    }
    const serve = (body: string) => vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(body, { status: 200 })));

    it('is off unless PLUGINS_INSTALL_ENABLED and PLUGINS_DIR are set', async () => {
        expect(setup({ PLUGINS_INSTALL_ENABLED: false }).installer.enabled()).toBe(false);
        expect(setup({ PLUGINS_DIR: '' }).installer.enabled()).toBe(false);
        await expect(setup({ PLUGINS_INSTALL_ENABLED: false }).installer.install({ url: 'https://x.test/p.mjs', sha256: sha('a') }, 'me')).rejects.toThrow('turned off');
    });

    it('refuses anything but https', async () => {
        await expect(setup().installer.install({ url: 'http://x.test/p.mjs', sha256: sha('a') }, 'me')).rejects.toThrow('https');
    });

    it('never executes a file whose checksum does not match', async () => {
        const marker = `EXECUTED_${Date.now()}`;
        serve(PLUGIN('evil-one', marker));
        await expect(setup().installer.install({ url: 'https://x.test/p.mjs', sha256: sha('something else') }, 'me')).rejects.toThrow('does not match the checksum');
        expect((globalThis as any)[marker]).toBeUndefined();
        expect(readdirSync(dir)).toEqual([]);
    });

    it('installs a verified plugin, disabled, and can remove it again', async () => {
        const body = PLUGIN('hello-hook', `OK_${Date.now()}`);
        serve(body);
        const { installer, registry, configs } = setup();
        const plugin = await installer.install({ url: 'https://x.test/p.mjs', sha256: sha(body).toUpperCase() }, 'me');
        expect(plugin.manifest.id).toBe('hello-hook');
        expect(registry.get('hello-hook')).toMatchObject({ source: 'external', path: join(dir, 'hello-hook') });
        expect(existsSync(join(dir, 'hello-hook', 'index.mjs'))).toBe(true);
        expect((await configs.resolve(plugin.manifest)).enabled).toBe(false);
        expect(readdirSync(dir)).toEqual(['hello-hook']); // no staging folder left behind

        await installer.uninstall('hello-hook', 'me');
        expect(registry.get('hello-hook')).toBeUndefined();
        expect(existsSync(join(dir, 'hello-hook'))).toBe(false);
    });

    it('refuses a duplicate id, and files that are not plugins', async () => {
        const body = PLUGIN('dup-one', `D_${Date.now()}`);
        serve(body);
        const { installer } = setup();
        await installer.install({ url: 'https://x.test/p.mjs', sha256: sha(body) }, 'me');
        await expect(installer.install({ url: 'https://x.test/p.mjs', sha256: sha(body) }, 'me')).rejects.toThrow('already installed');

        const junk = 'export default 42;';
        serve(junk);
        await expect(installer.install({ url: 'https://x.test/j.mjs', sha256: sha(junk) }, 'me')).rejects.toThrow('Not a valid plugin');
        expect(readdirSync(dir)).toEqual(['dup-one']);
    });

    it('only removes external plugins', async () => {
        const { installer, registry } = setup();
        registry.register({ manifest: { id: 'built-in', kind: 'notifier', name: 'b', description: 'd', version: '1', sdk: 2, config: [] }, check: async () => ({ ready: true }), notify: async () => undefined } as never, 'builtin');
        await expect(installer.uninstall('built-in', 'me')).rejects.toThrow('Only installed plugins');
        await expect(installer.uninstall('nope', 'me')).rejects.toThrow('Unknown plugin');
    });

    it('rejects an oversized download', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x'.repeat(10), { status: 200, headers: { 'content-length': String(3 * 1024 * 1024) } })));
        await expect(setup().installer.install({ url: 'https://x.test/big.mjs', sha256: sha('x') }, 'me')).rejects.toThrow('larger than 2 MB');
    });
});
