import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseManifest } from '@agent-platform/plugin-sdk';
import { PluginConfigService } from './plugin-config.service';
import type { PluginConfigStorage } from './plugin-config.repository';

class MemoryStorage implements PluginConfigStorage {
    rows = new Map<string, any>();
    kv = new Map<string, unknown>();
    async find(id: string) { return this.rows.get(id) ?? null; }
    async list() { return [...this.rows.values()]; }
    async upsert(id: string, v: any) {
        const row = { pluginId: id, enabled: true, values: {}, secretsEnc: {}, updatedBy: null, updatedAt: new Date(), ...this.rows.get(id), ...v };
        this.rows.set(id, row);
        return row;
    }
    async kvGet(p: string, k: string) { return this.kv.get(`${p}/${k}`) ?? null; }
    async kvSet(p: string, k: string, v: unknown) { this.kv.set(`${p}/${k}`, v); }
    async kvDelete(p: string, k: string) { this.kv.delete(`${p}/${k}`); }
}

const manifest = parseManifest({
    id: 'demo', kind: 'agent-provider', name: 'Demo', description: 'd', version: '1', sdk: 2,
    config: [
        { type: 'secret', key: 'apiKey', label: 'Key', required: true, env: 'DEMO_PLUGIN_API_KEY' },
        { type: 'url', key: 'baseUrl', label: 'URL', default: 'http://localhost:20128', env: 'DEMO_PLUGIN_URL' },
        { type: 'toggle', key: 'verbose', label: 'Verbose', default: false },
    ],
});

describe('PluginConfigService', () => {
    let storage: MemoryStorage;
    let service: PluginConfigService;
    beforeEach(() => {
        storage = new MemoryStorage();
        service = new PluginConfigService(storage);
        delete process.env.DEMO_PLUGIN_API_KEY;
        delete process.env.DEMO_PLUGIN_URL;
    });
    afterEach(() => {
        delete process.env.DEMO_PLUGIN_API_KEY;
        delete process.env.DEMO_PLUGIN_URL;
    });

    it('resolves defaults and is enabled by default', async () => {
        const resolved = await service.resolve(manifest);
        expect(resolved.enabled).toBe(true);
        expect(resolved.values).toEqual({ baseUrl: 'http://localhost:20128', verbose: false });
        expect(resolved.secret('apiKey')).toBeUndefined();
    });

    it('stores secrets ENCRYPTED, never returns them, and still resolves them for the plugin', async () => {
        const view = await service.save(manifest, { apiKey: 'sk-supersecret-value', verbose: true }, 'alice');
        expect(view.values.verbose).toBe(true);
        expect(view.secrets.apiKey).toEqual({ set: true, source: 'dashboard' });
        expect(JSON.stringify(view)).not.toContain('supersecret');

        const row = storage.rows.get('demo');
        expect(JSON.stringify(row)).not.toContain('supersecret'); // ciphertext only at rest
        expect(row.secretsEnc.apiKey.split(':')).toHaveLength(4);
        expect(row.updatedBy).toBe('alice');
        expect((await service.resolve(manifest)).secret('apiKey')).toBe('sk-supersecret-value');
    });

    it('leaves the stored secret alone when the field is omitted or empty', async () => {
        await service.save(manifest, { apiKey: 'sk-first-value' }, 'a');
        await service.save(manifest, { apiKey: '', verbose: true }, 'a');
        expect((await service.resolve(manifest)).secret('apiKey')).toBe('sk-first-value');
    });

    it('falls back to the legacy env var, and reports that source', async () => {
        process.env.DEMO_PLUGIN_API_KEY = 'sk-from-env-value';
        process.env.DEMO_PLUGIN_URL = 'http://env-router:1/';
        const view = await service.view(manifest);
        expect(view.secrets.apiKey).toEqual({ set: true, source: 'env' });
        expect((await service.resolve(manifest)).secret('apiKey')).toBe('sk-from-env-value');
        expect(view.values.baseUrl).toBe('http://env-router:1/');
        await service.save(manifest, { apiKey: 'sk-dashboard-wins' }, 'a');
        expect((await service.resolve(manifest)).secret('apiKey')).toBe('sk-dashboard-wins');
    });

    it('rejects invalid input with a readable message and saves nothing', async () => {
        await expect(service.save(manifest, { baseUrl: 'ftp://x', apiKey: 'sk-abcdefgh' }, 'a')).rejects.toThrow('baseUrl');
        await expect(service.save(manifest, { apiKey: 'sk-abcdefgh', surprise: 1 }, 'a')).rejects.toThrow('Unknown setting');
        await expect(service.save(manifest, {}, 'a')).rejects.toThrow('Required');
        expect(storage.rows.size).toBe(0);
    });

    it('clears a secret and can disable the plugin', async () => {
        await service.save(manifest, { apiKey: 'sk-abcdefgh' }, 'a');
        const view = await service.clearSecret(manifest, 'apiKey', 'a');
        expect(view.secrets.apiKey.set).toBe(false);
        await expect(service.clearSecret(manifest, 'baseUrl', 'a')).rejects.toThrow('Unknown secret');
        await service.setEnabled(manifest, false, 'a');
        expect((await service.resolve(manifest)).enabled).toBe(false);
    });

    it('treats an undecryptable secret as unset instead of crashing', async () => {
        storage.rows.set('demo', { pluginId: 'demo', enabled: true, values: {}, secretsEnc: { apiKey: 'a:b:c:d' } });
        expect((await service.resolve(manifest)).secret('apiKey')).toBeUndefined();
    });

    it('gives each plugin a private store, optionally encrypted at rest', async () => {
        const a = service.storeFor('a');
        const b = service.storeFor('b');
        await a.set('token', { v: 1 }, { encrypt: true });
        await a.set('plain', { v: 2 });
        expect(await a.get('token')).toEqual({ v: 1 });
        expect(await b.get('token')).toBeNull(); // namespaced
        expect(JSON.stringify([...storage.kv.entries()])).not.toContain('"v":1'); // encrypted blob
        expect(storage.kv.get('a/plain')).toEqual({ v: 2 });
        await a.delete('plain');
        expect(await a.get('plain')).toBeNull();
    });
});
