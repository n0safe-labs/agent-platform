import { describe, expect, it } from 'vitest';
import { canaryBucket, routeRuntimeCanary, type RuntimeCanaryConfig } from './canary';

const config = (percent: number, salt?: string): RuntimeCanaryConfig => ({
    percent,
    salt,
    stable: { adapterId: 'docker', image: 'agent:stable' },
    canary: { adapterId: 'docker', image: 'agent:canary' },
});

describe('routeRuntimeCanary', () => {
    it('keeps the same job on the same image across calls', () => {
        const first = routeRuntimeCanary('job-123', config(50));
        expect(routeRuntimeCanary('job-123', config(50))).toEqual(first);
        expect(first.bucket).toBe(canaryBucket('job-123'));
        expect(first.lane).toBe(first.bucket < 50 ? 'canary' : 'stable');
        expect(first.image).toBe(first.lane === 'canary' ? 'agent:canary' : 'agent:stable');
    });

    it('honours the explicit 0% and 100% lanes', () => {
        expect(routeRuntimeCanary('job-123', config(0))).toMatchObject({
            lane: 'stable',
            adapterId: 'docker',
            image: 'agent:stable',
        });
        expect(routeRuntimeCanary('job-123', config(100))).toMatchObject({
            lane: 'canary',
            adapterId: 'docker',
            image: 'agent:canary',
        });
    });

    it('splits a population deterministically and changes lanes with the salt', () => {
        const ids = Array.from({ length: 200 }, (_, index) => `job-${index}`);
        const lanes = ids.map((id) => routeRuntimeCanary(id, config(30)).lane);
        expect(new Set(lanes).size).toBe(2);
        expect(ids.map((id) => canaryBucket(id, 'a'))).not.toEqual(ids.map((id) => canaryBucket(id, 'b')));
    });
});
