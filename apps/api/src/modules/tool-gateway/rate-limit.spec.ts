import { describe, expect, it } from 'vitest';
import { ToolRateLimiter, type RateLimitRule } from './rate-limit';

function setup(rules: RateLimitRule[]) {
    let now = 1_000;
    const limiter = new ToolRateLimiter(rules, { clock: () => now });
    return { limiter, advance: (ms: number) => (now += ms) };
}

const request = { tool: 'repo.read', projectId: 'proj-1', agentId: 'agent-1' };

describe('ToolRateLimiter', () => {
    it('allows calls up to the tool limit and returns retry-after', () => {
        const { limiter } = setup([{ scope: 'tool', id: 'repo.read', limit: 2, windowMs: 1_000 }]);
        expect(limiter.evaluate(request)).toEqual({ allowed: true, retryAfterMs: 0, remaining: 1 });
        expect(limiter.evaluate(request)).toEqual({ allowed: true, retryAfterMs: 0, remaining: 0 });
        expect(limiter.evaluate(request)).toMatchObject({
            allowed: false,
            retryAfterMs: 1_000,
            remaining: 0,
            bucket: { scope: 'tool', id: 'repo.read', limit: 2, retryAfterMs: 1_000 },
        });
    });

    it('isolates project and agent buckets', () => {
        const { limiter } = setup([
            { scope: 'project', limit: 1, windowMs: 1_000 },
            { scope: 'agent', limit: 1, windowMs: 1_000 },
        ]);
        expect(limiter.evaluate(request).allowed).toBe(true);
        expect(limiter.evaluate(request)).toMatchObject({ allowed: false, bucket: { scope: 'project', id: 'proj-1' } });
        expect(limiter.evaluate({ ...request, projectId: 'proj-2' })).toMatchObject({
            allowed: false,
            bucket: { scope: 'agent', id: 'agent-1' },
        });
        expect(limiter.evaluate({ ...request, projectId: 'proj-2', agentId: 'agent-2' }).allowed).toBe(true);
    });

    it('does not consume quota from other buckets when one denies', () => {
        let now = 1_000;
        const limiter = new ToolRateLimiter(
            [
                { scope: 'tool', id: 'repo.read', limit: 2, windowMs: 1_000 },
                { scope: 'project', limit: 1, windowMs: 500 },
            ],
            { clock: () => now },
        );

        expect(limiter.evaluate(request).allowed).toBe(true);
        expect(limiter.evaluate(request)).toMatchObject({ allowed: false, bucket: { scope: 'project' } });

        now += 500;
        // If the denied call had consumed the tool bucket, this call would be denied.
        expect(limiter.evaluate(request).allowed).toBe(true);
        expect(limiter.evaluate(request)).toMatchObject({ allowed: false, bucket: { scope: 'tool' } });
    });

    it('supports costs and stacked rules', () => {
        const { limiter } = setup([
            { scope: 'tool', limit: 5, windowMs: 1_000 },
            { scope: 'agent', id: 'agent-1', limit: 5, windowMs: 1_000 },
        ]);
        expect(limiter.evaluate({ ...request, cost: 3 })).toMatchObject({ allowed: true, remaining: 2 });
        expect(limiter.evaluate({ ...request, cost: 3 })).toMatchObject({ allowed: false, retryAfterMs: 1_000 });
        expect(limiter.evaluate({ ...request, cost: 2 }).allowed).toBe(true);
    });

    it('allows everything when no rule applies', () => {
        const { limiter } = setup([]);
        expect(limiter.evaluate(request)).toEqual({ allowed: true, retryAfterMs: 0, remaining: null });
    });

    it('validates rules and request fields', () => {
        expect(() => new ToolRateLimiter([{ scope: 'tool', limit: 0, windowMs: 1 }])).toThrow(/limit/);
        expect(() => new ToolRateLimiter([{ scope: 'tool', limit: 1, windowMs: 0 }])).toThrow(/windowMs/);
        expect(() => new ToolRateLimiter([{ scope: 'other' as never, limit: 1, windowMs: 1 }])).toThrow(/scope/);
        const { limiter } = setup([{ scope: 'tool', limit: 1, windowMs: 1_000 }]);
        expect(() => limiter.evaluate({ ...request, cost: 0 })).toThrow(/cost/);
        expect(() => limiter.evaluate({ ...request, projectId: '' })).toThrow(/projectId/);
    });
});
