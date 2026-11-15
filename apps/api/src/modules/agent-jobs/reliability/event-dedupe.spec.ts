import { describe, expect, it } from 'vitest';
import { EventDedupe, sseKey, webhookKey } from './event-dedupe';

function setup(options: { ttlMs?: number; capacity?: number } = {}) {
    let now = 2_000;
    const dedupe = new EventDedupe({ clock: () => now, ttlMs: 1_000, capacity: 3, ...options });
    return { dedupe, advance: (ms: number) => (now += ms) };
}

describe('EventDedupe', () => {
    it('accepts the first event and reports a duplicate replay', () => {
        const { dedupe } = setup();
        expect(dedupe.accept('webhook', 'delivery-1')).toEqual({
            status: 'accepted',
            key: 'delivery-1',
            expiresAt: 3_000,
        });
        expect(dedupe.accept('webhook', 'delivery-1')).toEqual({
            status: 'duplicate',
            key: 'delivery-1',
            seenAt: 2_000,
            expiresAt: 3_000,
        });
        expect(dedupe.size()).toBe(1);
    });

    it('scopes webhook and SSE keys independently', () => {
        const { dedupe } = setup();
        expect(dedupe.accept('webhook', 'k').status).toBe('accepted');
        expect(dedupe.accept('sse', 'k').status).toBe('accepted');
        expect(dedupe.has('webhook', 'k')).toBe(true);
        expect(dedupe.has('sse', 'missing')).toBe(false);
        expect(dedupe.size()).toBe(2);
    });

    it('accepts again after the TTL expires', () => {
        const { dedupe, advance } = setup();
        dedupe.accept('webhook', 'k');
        advance(999);
        expect(dedupe.accept('webhook', 'k').status).toBe('duplicate');
        advance(1);
        expect(dedupe.accept('webhook', 'k')).toMatchObject({ status: 'accepted', expiresAt: 4_000 });
    });

    it('prunes expired entries and counts removals', () => {
        const { dedupe, advance } = setup();
        dedupe.accept('webhook', 'a');
        advance(400);
        dedupe.accept('webhook', 'b');
        advance(600);

        expect(dedupe.prune()).toBe(1);
        expect(dedupe.size()).toBe(1);
        expect(dedupe.has('webhook', 'b')).toBe(true);
        expect(dedupe.prune()).toBe(0);

        dedupe.reset();
        expect(dedupe.size()).toBe(0);
    });

    it('stays bounded by evicting the oldest entry', () => {
        const { dedupe, advance } = setup({ capacity: 2 });
        dedupe.accept('sse', 'run:1');
        advance(1);
        dedupe.accept('sse', 'run:2');
        advance(1);
        dedupe.accept('sse', 'run:3');

        expect(dedupe.size()).toBe(2);
        expect(dedupe.has('sse', 'run:1')).toBe(false);
        expect(dedupe.has('sse', 'run:3')).toBe(true);
    });

    it('derives webhook keys from delivery id or payload hash', () => {
        expect(webhookKey({ id: 'abc', name: 'pr', payload: { n: 1 } })).toBe('delivery:abc');
        const first = webhookKey({ name: 'pr', payload: { a: 1, b: 2 } });
        const reordered = webhookKey({ name: 'pr', payload: { b: 2, a: 1 } });
        expect(first).toBe(reordered);
        expect(first.startsWith('pr:')).toBe(true);
        expect(webhookKey({ payload: { a: 1 } }).startsWith('event:')).toBe(true);
    });

    it('derives SSE keys from run and sequence', () => {
        expect(sseKey('run-1', 7)).toBe('run-1:7');
        expect(sseKey('run-1', '7')).toBe('run-1:7');
        expect(() => sseKey('', 1)).toThrow(/runId/);
    });

    it('validates keys and options', () => {
        const { dedupe } = setup();
        expect(() => dedupe.accept('webhook', '')).toThrow(/event key/);
        expect(() => setup({ ttlMs: 0 })).toThrow(/ttlMs/);
        expect(() => setup({ capacity: 0 })).toThrow(/capacity/);
    });
});
