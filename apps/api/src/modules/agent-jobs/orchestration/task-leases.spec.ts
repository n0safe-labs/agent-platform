import { describe, expect, it } from 'vitest';
import { LeaseManager } from './task-leases';

const setUp = (defaultTtlMs = 100) => {
    let now = 1_000;
    const manager = new LeaseManager({ now: () => now, defaultTtlMs });
    return {
        manager,
        advance: (ms: number) => {
            now += ms;
        },
        at: () => now,
    };
};

describe('LeaseManager', () => {
    it('acquires a lease with the default ttl', () => {
        const { manager, at } = setUp();
        const result = manager.acquire('file:a.ts', 'agent-1');
        expect(result).toEqual({
            ok: true,
            lease: { key: 'file:a.ts', owner: 'agent-1', acquiredAt: at(), expiresAt: at() + 100, renewedAt: null },
        });
        expect(manager.isHeld('file:a.ts')).toBe(true);
        expect(manager.get('file:a.ts')).toEqual(result.ok ? result.lease : null);
    });

    it('reports a conflict while another owner holds a live lease', () => {
        const { manager, advance } = setUp();
        manager.acquire('file:a.ts', 'agent-1');
        advance(99);
        const conflict = manager.acquire('file:a.ts', 'agent-2');
        expect(conflict).toEqual({ ok: false, reason: 'conflict', holder: 'agent-1', expiresAt: 1_100 });
    });

    it('lets a new owner take over exactly when the lease expires', () => {
        const { manager, advance, at } = setUp();
        manager.acquire('file:a.ts', 'agent-1');
        advance(100);
        expect(manager.isHeld('file:a.ts')).toBe(false);
        const result = manager.acquire('file:a.ts', 'agent-2');
        expect(result).toEqual({
            ok: true,
            lease: { key: 'file:a.ts', owner: 'agent-2', acquiredAt: at(), expiresAt: at() + 100, renewedAt: null },
        });
    });

    it('renews from now and only for the owner', () => {
        const { manager, advance } = setUp();
        manager.acquire('file:a.ts', 'agent-1');
        advance(50);
        const renewed = manager.renew('file:a.ts', 'agent-1', 200);
        expect(renewed).toEqual({
            ok: true,
            lease: { key: 'file:a.ts', owner: 'agent-1', acquiredAt: 1_000, expiresAt: 1_250, renewedAt: 1_050 },
        });
        expect(manager.renew('file:a.ts', 'agent-2')).toEqual({ ok: false, reason: 'not-owner', holder: 'agent-1' });
    });

    it('cannot renew a missing or expired lease', () => {
        const { manager, advance } = setUp();
        expect(manager.renew('missing', 'agent-1')).toEqual({ ok: false, reason: 'not-found' });
        manager.acquire('file:a.ts', 'agent-1');
        advance(100);
        expect(manager.renew('file:a.ts', 'agent-1')).toEqual({ ok: false, reason: 'not-found' });
    });

    it('releases idempotently and never releases another owners lease', () => {
        const { manager } = setUp();
        manager.acquire('file:a.ts', 'agent-1');
        expect(manager.release('file:a.ts', 'agent-2')).toEqual({ ok: false, reason: 'not-owner', holder: 'agent-1' });
        expect(manager.isHeld('file:a.ts')).toBe(true);
        expect(manager.release('file:a.ts', 'agent-1')).toEqual({ ok: true, released: true });
        expect(manager.release('file:a.ts', 'agent-1')).toEqual({ ok: true, released: false });
        expect(manager.release('never', 'agent-1')).toEqual({ ok: true, released: false });
    });

    it('treats an expired lease as already released', () => {
        const { manager, advance } = setUp();
        manager.acquire('file:a.ts', 'agent-1');
        advance(100);
        expect(manager.release('file:a.ts', 'agent-1')).toEqual({ ok: true, released: false });
    });

    it('sweeps expired leases and lists live ones in key order', () => {
        const { manager, advance } = setUp();
        manager.acquire('b', 'agent-1', 50);
        manager.acquire('a', 'agent-2', 50);
        manager.acquire('c', 'agent-3', 500);
        expect(manager.list().map((lease) => lease.key)).toEqual(['a', 'b', 'c']);
        advance(51);
        expect(manager.sweep()).toEqual(['a', 'b']);
        expect(manager.list().map((lease) => lease.key)).toEqual(['c']);
    });

    it('hands out copies so callers cannot mutate stored state', () => {
        const { manager } = setUp();
        const result = manager.acquire('file:a.ts', 'agent-1');
        if (!result.ok) throw new Error('expected a lease');
        result.lease.owner = 'intruder';
        expect(manager.get('file:a.ts')?.owner).toBe('agent-1');
        const listed = manager.list()[0];
        if (!listed) throw new Error('expected a lease');
        listed.expiresAt = 0;
        expect(manager.isHeld('file:a.ts')).toBe(true);
    });

    it('validates keys, owners, ttl and the clock', () => {
        const { manager } = setUp();
        expect(() => manager.acquire('', 'agent-1')).toThrow(TypeError);
        expect(() => manager.acquire('key', '  ')).toThrow(TypeError);
        expect(() => manager.acquire('key', 'agent-1', 0)).toThrow(RangeError);
        expect(() => manager.acquire('key', 'agent-1', Number.NaN)).toThrow(RangeError);
        expect(() => manager.get('')).toThrow(TypeError);
        expect(() => new LeaseManager({ now: () => Number.NaN })).not.toThrow();
        const broken = new LeaseManager({ now: () => Number.NaN });
        expect(() => broken.acquire('key', 'agent-1')).toThrow(RangeError);
    });
});
