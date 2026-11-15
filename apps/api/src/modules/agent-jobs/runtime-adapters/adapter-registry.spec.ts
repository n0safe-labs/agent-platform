import { describe, expect, it } from 'vitest';
import { AdapterRegistry } from './adapter-registry';
import {
    unavailableCapabilities,
    unsupported,
    type CapabilityState,
    type RuntimeAdapter,
    type WorkerRequirement,
} from './runtime-adapter';

function fakeAdapter(id: string, supported: readonly WorkerRequirement[], available = true): RuntimeAdapter {
    const capabilities = unavailableCapabilities(`not supported by ${id}`);
    for (const capability of supported) capabilities[capability] = { supported: true };
    return {
        id,
        kind: 'local',
        aliases: [],
        probeCapabilities: async () => ({
            adapterId: id,
            kind: 'local',
            available,
            detail: available ? `${id} is available` : `${id} is down`,
            capabilities,
        }),
        createWorker: async () => unsupported('test adapter'),
        startWorker: async () => unsupported('test adapter'),
        stopWorker: async () => unsupported('test adapter'),
        exec: async () => unsupported('test adapter'),
        snapshot: async () => unsupported('test adapter'),
        restore: async () => unsupported('test adapter'),
        rotate: async () => unsupported('test adapter'),
        health: async () => ({ adapterId: id, ok: available, detail: id, checkedAt: 1 }),
    };
}

describe('AdapterRegistry', () => {
    it('resolves ids and aliases, and rejects duplicate registrations', () => {
        const registry = new AdapterRegistry();
        const local = fakeAdapter('local', ['shell']);
        registry.register(local, { aliases: ['host'] });

        expect(registry.resolve('local')).toBe(local);
        expect(registry.resolve('host')).toBe(local);
        expect(registry.resolve('missing')).toBeUndefined();
        expect(() => registry.register(fakeAdapter('local', []))).toThrow(RangeError);
        expect(() => registry.register(fakeAdapter('other', []), { aliases: ['host'] })).toThrow(RangeError);
    });

    it('falls back to the first adapter that really supports every requirement', async () => {
        const registry = new AdapterRegistry();
        const lean = fakeAdapter('lean', ['shell']);
        const full = fakeAdapter('full', ['shell', 'git', 'browser']);
        registry.register(lean, { priority: 10 });
        registry.register(full, { priority: 1 });

        const resolved = await registry.resolveForRequirements('lean', ['git', 'browser'], ['full']);
        expect(resolved.ok).toBe(true);
        if (resolved.ok) {
            expect(resolved.adapter).toBe(full);
            expect(resolved.chain).toEqual(['lean', 'full']);
        }
    });

    it('reports every rejection reason instead of silently succeeding', async () => {
        const registry = new AdapterRegistry();
        registry.register(fakeAdapter('no-git', ['shell']));
        registry.register(fakeAdapter('down', ['git'], false));

        const resolved = await registry.resolveForRequirements('no-git', ['git'], ['down']);
        expect(resolved.ok).toBe(false);
        if (!resolved.ok) {
            expect(resolved.chain).toEqual(['no-git', 'down']);
            expect(resolved.rejected[0]).toMatchObject({ id: 'no-git' });
            expect(resolved.rejected[0]?.reasons[0]).toContain('git');
            expect(resolved.rejected[1]?.reasons[0]).toContain('down is down');
        }
    });

    it('uses registered priority as the implicit fallback chain', async () => {
        const registry = new AdapterRegistry();
        const low = fakeAdapter('low', ['git']);
        const high = fakeAdapter('high', ['git']);
        registry.register(low, { priority: 1 });
        registry.register(high, { priority: 9 });

        const resolved = await registry.resolveForRequirements('missing', ['git']);
        expect(resolved.ok).toBe(true);
        if (resolved.ok) expect(resolved.adapter).toBe(high);
    });
});

describe('capability report helpers', () => {
    it('keeps unsupported reasons and does not promote unknown capabilities', () => {
        const map = unavailableCapabilities('nothing here');
        expect(map.browser).toEqual({ supported: false, reason: 'nothing here' });
        expect(map as Record<string, CapabilityState>).toBeDefined();
    });
});
