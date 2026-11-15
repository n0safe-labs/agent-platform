import { describe, expect, it } from 'vitest';
import { canaryBucket, routeCanary, type CanaryConfig } from './canary-router';

const config = (percent: number, salt?: string): CanaryConfig => ({
    percent,
    salt,
    canary: { runtime: 'node-22-canary', image: 'agent:canary' },
    stable: { runtime: 'node-20', image: 'agent:stable' },
});

describe('canaryBucket', () => {
    it('is stable, in range, and saltable', () => {
        const first = canaryBucket('job-123');
        expect(canaryBucket('job-123')).toBe(first);
        expect(first).toBeGreaterThanOrEqual(0);
        expect(first).toBeLessThan(100);

        const salted = new Set(Array.from({ length: 20 }, (_, index) => canaryBucket(`job-${index}`, 'salt-a')));
        expect(salted.size).toBeGreaterThan(1);
        expect(Array.from({ length: 20 }, (_, index) => canaryBucket(`job-${index}`, 'salt-a'))).toEqual(
            Array.from({ length: 20 }, (_, index) => canaryBucket(`job-${index}`, 'salt-a')),
        );
    });
});

describe('routeCanary', () => {
    it('always uses the stable lane at 0%', () => {
        const decision = routeCanary('job-123', config(0));
        expect(decision).toMatchObject({
            lane: 'stable',
            percent: 0,
            runtime: 'node-20',
            image: 'agent:stable',
            reason: 'stable lane: canary disabled (0%)',
        });
    });

    it('always uses the canary lane at 100%', () => {
        const decision = routeCanary('job-123', config(100));
        expect(decision).toMatchObject({
            lane: 'canary',
            percent: 100,
            runtime: 'node-22-canary',
            image: 'agent:canary',
            reason: 'canary lane: canary enabled (100%)',
        });
    });

    it('routes by the stable bucket and explains the choice', () => {
        const ids = Array.from({ length: 300 }, (_, index) => `job-${index}`);
        const routed = ids.map((id) => ({ id, decision: routeCanary(id, config(25)) }));
        const canary = routed.filter(({ decision }) => decision.lane === 'canary');
        const stable = routed.filter(({ decision }) => decision.lane === 'stable');
        expect(canary.length).toBeGreaterThan(0);
        expect(stable.length).toBeGreaterThan(0);
        expect(canary.length + stable.length).toBe(ids.length);
        for (const { id, decision } of routed) {
            expect(decision.bucket).toBe(canaryBucket(id));
            expect(decision.lane).toBe(decision.bucket < 25 ? 'canary' : 'stable');
            expect(decision.reason).toContain(decision.lane === 'canary' ? '< 25%' : '>= 25%');
        }
    });

    it('keeps a job in the same lane on retries and changes lanes with the salt', () => {
        const job = 'retry-me';
        expect(routeCanary(job, config(50))).toEqual(routeCanary(job, config(50)));

        const bucketsA = Array.from({ length: 50 }, (_, index) => canaryBucket(`job-${index}`, 'a'));
        const bucketsB = Array.from({ length: 50 }, (_, index) => canaryBucket(`job-${index}`, 'b'));
        expect(bucketsA).not.toEqual(bucketsB);
    });

    it('rejects invalid job ids, percentages, targets and salts', () => {
        expect(() => routeCanary('', config(10))).toThrow(TypeError);
        expect(() => routeCanary('job', config(-1))).toThrow(RangeError);
        expect(() => routeCanary('job', config(101))).toThrow(RangeError);
        expect(() => routeCanary('job', config(Number.NaN))).toThrow(RangeError);
        expect(() => canaryBucket('')).toThrow(TypeError);
        expect(() => canaryBucket('job', 1 as never)).toThrow(TypeError);
        expect(() => routeCanary('job', { ...config(10), salt: 1 as never })).toThrow(TypeError);
        expect(() => routeCanary('job', { ...config(10), canary: { runtime: '', image: 'x' } })).toThrow(TypeError);
        expect(() => routeCanary('job', { ...config(10), stable: { runtime: 'x', image: ' ' } })).toThrow(TypeError);
        expect(() => routeCanary('job', null as never)).toThrow(TypeError);
    });
});
