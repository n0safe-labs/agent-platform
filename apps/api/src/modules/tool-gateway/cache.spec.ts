import { describe, expect, it } from 'vitest';
import { ToolResultCache, type CacheInvalidation } from './cache';

function setup(options: { ttlMs?: number; maxEntries?: number } = {}) {
    let now = 1_000;
    const cache = new ToolResultCache<string>({ clock: () => now, ...options });
    const events: CacheInvalidation[] = [];
    cache.onInvalidate((event) => events.push(event));
    return { cache, events, advance: (ms: number) => (now += ms) };
}

const input = { tool: 'repo.read', args: { path: 'a.ts', options: { deep: true, limit: 2 } }, scope: 'proj-1:agent-1' };

describe('ToolResultCache', () => {
    it('keys by tool, stable args and scope', () => {
        const { cache } = setup();
        const reordered = { tool: 'repo.read', args: { options: { limit: 2, deep: true }, path: 'a.ts' }, scope: 'proj-1:agent-1' };
        expect(cache.key(input)).toBe(cache.key(reordered));
        expect(cache.key(input)).not.toBe(cache.key({ ...input, scope: 'proj-1:agent-2' }));
        expect(cache.key(input)).not.toBe(cache.key({ ...input, tool: 'repo.write' }));
        expect(cache.key(input)).toMatch(/^[a-f0-9]{64}$/);
    });

    it('stores, hits and expires by TTL', () => {
        const { cache, events, advance } = setup({ ttlMs: 100 });
        cache.set(input, 'value');
        expect(cache.get(input)).toEqual({ hit: true, value: 'value', ageMs: 0 });
        advance(99);
        expect(cache.get(input)).toMatchObject({ hit: true, ageMs: 99 });
        advance(1);
        expect(cache.get(input)).toEqual({ hit: false });
        expect(events.at(-1)).toMatchObject({ reason: 'expired', key: cache.key(input) });
    });

    it('evicts the oldest entry past maxEntries and notifies hooks', () => {
        const { cache, events } = setup({ maxEntries: 2 });
        cache.set({ ...input, args: { path: 'a' } }, 'a');
        cache.set({ ...input, args: { path: 'b' } }, 'b');
        cache.set({ ...input, args: { path: 'c' } }, 'c');

        expect(cache.size()).toBe(2);
        expect(cache.get({ ...input, args: { path: 'a' } })).toEqual({ hit: false });
        expect(cache.get({ ...input, args: { path: 'c' } })).toMatchObject({ hit: true, value: 'c' });
        expect(events.some((event) => event.reason === 'evicted')).toBe(true);
    });

    it('invalidates one key, a tool, a scope or everything', () => {
        const { cache, events } = setup();
        cache.set({ ...input, args: { path: 'a' } }, 'a');
        cache.set({ ...input, args: { path: 'b' } }, 'b');
        cache.set({ ...input, tool: 'repo.write', args: { path: 'a' } }, 'w');

        expect(cache.invalidate({ ...input, args: { path: 'a' } })).toBe(true);
        expect(cache.invalidate({ ...input, args: { path: 'a' } })).toBe(false);
        expect(cache.invalidateTool('repo.write')).toBe(1);
        expect(cache.invalidateScope('proj-1:agent-1')).toBe(1);
        expect(cache.size()).toBe(0);

        cache.set(input, 'again');
        cache.clear();
        expect(cache.size()).toBe(0);
        expect(events.map((event) => event.reason)).toEqual(
            expect.arrayContaining(['invalidated', 'cleared']),
        );
    });

    it('refreshes LRU order on hit and unsubscribes hooks', () => {
        const { cache, events } = setup({ maxEntries: 2 });
        cache.set({ ...input, args: { path: 'a' } }, 'a');
        cache.set({ ...input, args: { path: 'b' } }, 'b');
        cache.get({ ...input, args: { path: 'a' } });
        cache.set({ ...input, args: { path: 'c' } }, 'c');

        expect(cache.get({ ...input, args: { path: 'a' } }).hit).toBe(true);
        expect(cache.get({ ...input, args: { path: 'b' } }).hit).toBe(false);

        const before = events.length;
        const unsubscribe = cache.onInvalidate(() => undefined);
        unsubscribe();
        cache.invalidate({ ...input, args: { path: 'a' } });
        expect(events.length).toBe(before + 1);
    });

    it('validates options and key inputs', () => {
        expect(() => new ToolResultCache({ ttlMs: 0 })).toThrow(/ttlMs/);
        expect(() => new ToolResultCache({ maxEntries: 0 })).toThrow(/maxEntries/);
        const { cache } = setup();
        expect(() => cache.key({ tool: '', args: {}, scope: 's' })).toThrow(/tool/);
        expect(() => cache.key({ tool: 't', args: {}, scope: '' })).toThrow(/scope/);
    });
});
