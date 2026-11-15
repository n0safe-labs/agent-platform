import { describe, expect, it } from 'vitest';
import { planWarmPool, type WarmWorker } from './warm-pool';

const NOW = 10_000;
const policy = { desired: 3, min: 1, max: 5, idleTtlMs: 5_000 };

const worker = (id: string, state: WarmWorker['state'], idleSince?: number): WarmWorker => ({ id, state, idleSince });

describe('planWarmPool', () => {
    it('recycles idle workers past TTL and starts replacements to reach the target', () => {
        const plan = planWarmPool(
            [worker('busy', 'busy', 0), worker('old', 'idle', 0), worker('fresh', 'idle', 9_000)],
            policy,
            NOW,
        );
        expect(plan.target).toBe(3);
        expect(plan.stop).toEqual(['old']);
        expect(plan.start).toBe(1);
        expect(plan.keep).toEqual(['busy', 'fresh']);
        expect(plan.reason).toContain('idle past TTL');
    });

    it('clamps desired between min and max', () => {
        expect(planWarmPool([], { ...policy, desired: 0 }, NOW).target).toBe(1);
        expect(planWarmPool([], { ...policy, desired: 99 }, NOW).target).toBe(5);
        expect(planWarmPool([], { ...policy, desired: 4 }, NOW).start).toBe(4);
    });

    it('does not count or stop draining workers', () => {
        const plan = planWarmPool([worker('leaving', 'draining', 0)], { ...policy, desired: 1 }, NOW);
        expect(plan.draining).toEqual(['leaving']);
        expect(plan.stop).toEqual([]);
        expect(plan.start).toBe(1);
        expect(plan.keep).toEqual([]);
    });

    it('keeps busy workers even when the pool is above target', () => {
        const plan = planWarmPool(
            [worker('b1', 'busy'), worker('b2', 'busy', 0)],
            { desired: 0, min: 0, max: 2, idleTtlMs: 1_000 },
            NOW,
        );
        expect(plan.target).toBe(0);
        expect(plan.stop).toEqual([]);
        expect(plan.start).toBe(0);
        expect(plan.keep).toEqual(['b1', 'b2']);
    });

    it('stops the oldest idle workers when above target and rejects invalid policies', () => {
        const plan = planWarmPool(
            [worker('a', 'idle', 8_000), worker('b', 'idle', 1_000), worker('c', 'idle', 9_000)],
            { desired: 1, min: 0, max: 3, idleTtlMs: 60_000 },
            NOW,
        );
        expect(plan.stop).toEqual(['a', 'b']);
        expect(plan.keep).toEqual(['c']);

        expect(() => planWarmPool([], { ...policy, min: 4, max: 2 }, NOW)).toThrow(RangeError);
        expect(() => planWarmPool([worker('x', 'idle'), worker('x', 'idle')], policy, NOW)).toThrow(RangeError);
    });
});
