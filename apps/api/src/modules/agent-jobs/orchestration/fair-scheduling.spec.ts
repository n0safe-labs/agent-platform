import { describe, expect, it } from 'vitest';
import { computeClaimOrder } from './fair-scheduling';

const ids = (claims: ReturnType<typeof computeClaimOrder>) => claims.map((claim) => claim.jobId);

describe('computeClaimOrder', () => {
    it('orders jobs inside a project by priority, age and id', () => {
        const claims = computeClaimOrder([
            {
                project: 'p',
                jobs: [
                    { id: 'b', createdAt: 0 },
                    { id: 'a', createdAt: 0 },
                    { id: 'late', createdAt: 5 },
                    { id: 'high', priority: 2, createdAt: 10 },
                ],
            },
        ]);
        expect(ids(claims)).toEqual(['high', 'a', 'b', 'late']);
        expect(claims.map((claim) => claim.order)).toEqual([0, 1, 2, 3]);
        expect(claims[0]).toMatchObject({ project: 'p', projectPriority: 0, jobPriority: 2 });
    });

    it('serves every higher-priority project before a lower-priority one', () => {
        const claims = computeClaimOrder([
            { project: 'low', priority: 0, weight: 100, jobs: [{ id: 'l1' }, { id: 'l2' }] },
            { project: 'high', priority: 10, weight: 1, jobs: [{ id: 'h1' }, { id: 'h2' }] },
        ]);
        expect(ids(claims)).toEqual(['h1', 'h2', 'l1', 'l2']);
    });

    it('shares a tier by weight without bursts or starvation', () => {
        const claims = computeClaimOrder([
            { project: 'A', weight: 1, jobs: Array.from({ length: 2 }, (_, index) => ({ id: `a${index}` })) },
            { project: 'B', weight: 3, jobs: Array.from({ length: 6 }, (_, index) => ({ id: `b${index}` })) },
        ]);
        expect(claims).toHaveLength(8);
        expect(claims.filter((claim) => claim.project === 'A')).toHaveLength(2);
        expect(claims.filter((claim) => claim.project === 'B')).toHaveLength(6);
        expect(claims[0]?.project).toBe('B');
    });

    it('drains the remaining projects when one runs out', () => {
        const claims = computeClaimOrder([
            { project: 'A', weight: 3, jobs: [{ id: 'a1' }] },
            { project: 'B', weight: 1, jobs: [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }] },
        ]);
        expect(ids(claims)).toEqual(['a1', 'b1', 'b2', 'b3']);
    });

    it('is independent of input order', () => {
        const queues = [
            { project: 'A', priority: 1, weight: 2, jobs: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] },
            { project: 'B', priority: 1, weight: 1, jobs: [{ id: 'b1' }, { id: 'b2' }] },
            { project: 'C', priority: 5, weight: 1, jobs: [{ id: 'c1' }] },
        ];
        const forward = computeClaimOrder(queues);
        expect(computeClaimOrder([...queues].reverse())).toEqual(forward);
        expect(computeClaimOrder(queues)).toEqual(forward);
    });

    it('ignores empty projects and returns an empty order for no work', () => {
        expect(computeClaimOrder([])).toEqual([]);
        expect(computeClaimOrder([{ project: 'empty', jobs: [] }])).toEqual([]);
        expect(
            ids(
                computeClaimOrder([
                    { project: 'empty', jobs: [] },
                    { project: 'busy', jobs: [{ id: 'j' }] },
                ]),
            ),
        ).toEqual(['j']);
    });

    it('rejects duplicate projects and job ids', () => {
        expect(() =>
            computeClaimOrder([
                { project: 'p', jobs: [] },
                { project: 'p', jobs: [] },
            ]),
        ).toThrow(/duplicate project/);
        expect(() =>
            computeClaimOrder([
                { project: 'a', jobs: [{ id: 'j' }] },
                { project: 'b', jobs: [{ id: 'j' }] },
            ]),
        ).toThrow(/duplicate job/);
        expect(() => computeClaimOrder([{ project: 'a', jobs: [{ id: 'j' }, { id: 'j' }] }])).toThrow(/duplicate job/);
    });

    it('rejects invalid priorities, weights, names and jobs', () => {
        expect(() => computeClaimOrder([{ project: ' ', jobs: [] }])).toThrow(TypeError);
        expect(() => computeClaimOrder([{ project: 'p', weight: 0, jobs: [] }])).toThrow(RangeError);
        expect(() => computeClaimOrder([{ project: 'p', weight: Number.NaN, jobs: [] }])).toThrow(RangeError);
        expect(() => computeClaimOrder([{ project: 'p', priority: Number.POSITIVE_INFINITY, jobs: [] }])).toThrow(RangeError);
        expect(() => computeClaimOrder([{ project: 'p', jobs: [{ id: ' ' }] }])).toThrow(TypeError);
        expect(() => computeClaimOrder([{ project: 'p', jobs: [{ id: 'j', priority: Number.NaN }] }])).toThrow(RangeError);
        expect(() => computeClaimOrder([{ project: 'p', jobs: [{ id: 'j', createdAt: Number.NaN }] }])).toThrow(RangeError);
        expect(() => computeClaimOrder([{ project: 'p', jobs: 'nope' as never }])).toThrow(TypeError);
        expect(() => computeClaimOrder('nope' as never)).toThrow(TypeError);
    });
});
