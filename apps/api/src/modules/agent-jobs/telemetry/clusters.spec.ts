import { describe, expect, it } from 'vitest';
import { clusterFailures, UNKNOWN_DIMENSION_VALUE, type FailureRecord } from './clusters';

const base = (overrides: Partial<FailureRecord> = {}): FailureRecord => ({
    kind: 'timeout',
    repo: 'repo-a',
    model: 'model-a',
    tool: 'bash',
    promptVersion: 'p1',
    ...overrides,
});

describe('clusterFailures', () => {
    it('clusters by every dimension by default', () => {
        const result = clusterFailures([
            base({ id: '1' }),
            base({ id: '2' }),
            base({ id: '3', repo: 'repo-b' }),
            base({ id: '4', kind: 'compile' }),
        ]);
        expect(result.total).toBe(4);
        expect(result.clusters).toHaveLength(3);
        expect(result.clusters[0]).toMatchObject({ count: 2, share: 0.5 });
        expect(result.clusters[0].dimensions).toEqual({
            kind: 'timeout',
            repo: 'repo-a',
            model: 'model-a',
            tool: 'bash',
            promptVersion: 'p1',
        });
        expect(result.clusters[0].examples.map((example) => example.id)).toEqual(['1', '2']);
    });

    it('reports per-dimension counts and buckets missing values as unknown', () => {
        const result = clusterFailures([
            base(),
            base({ repo: undefined }),
            base({ kind: 'compile', repo: 'repo-b' }),
        ]);
        expect(result.byDimension.kind).toEqual([
            { value: 'timeout', count: 2 },
            { value: 'compile', count: 1 },
        ]);
        expect(result.byDimension.repo).toEqual([
            { value: 'repo-a', count: 1 },
            { value: 'repo-b', count: 1 },
            { value: UNKNOWN_DIMENSION_VALUE, count: 1 },
        ]);
    });

    it('supports a restricted dimension set', () => {
        const result = clusterFailures([base({ repo: 'a' }), base({ repo: 'b' })], { dimensions: ['kind'] });
        expect(result.clusters).toHaveLength(1);
        expect(result.clusters[0].count).toBe(2);
        expect(result.clusters[0].dimensions).toEqual({ kind: 'timeout' });
        expect(Object.keys(result.byDimension)).toEqual(['kind']);
    });

    it('bounds example lists', () => {
        const result = clusterFailures([base(), base(), base(), base()], { maxExamples: 2 });
        expect(result.clusters[0].count).toBe(4);
        expect(result.clusters[0].examples).toHaveLength(2);
    });

    it('bounds the cluster list and reports truncation', () => {
        const result = clusterFailures(
            [base({ kind: 'a' }), base({ kind: 'b' }), base({ kind: 'c' })],
            { dimensions: ['kind'], maxClusters: 2 },
        );
        expect(result.clusters.map((cluster) => cluster.dimensions.kind)).toEqual(['a', 'b']);
        expect(result.truncatedClusters).toBe(1);
    });

    it('tracks the first and last observation time', () => {
        const result = clusterFailures([base({ at: 300 }), base({ at: 100 }), base({ at: 200 })]);
        expect(result.clusters[0].firstSeen).toBe(100);
        expect(result.clusters[0].lastSeen).toBe(300);
    });

    it('handles an empty failure list', () => {
        expect(clusterFailures([])).toMatchObject({ total: 0, clusters: [], truncatedClusters: 0 });
    });

    it('validates dimensions and records', () => {
        expect(() => clusterFailures([base()], { dimensions: [] })).toThrow(RangeError);
        expect(() => clusterFailures([base()], { dimensions: ['nope' as never] })).toThrow(TypeError);
        expect(() => clusterFailures([base({ kind: ' ' })])).toThrow(TypeError);
        expect(() => clusterFailures([base({ at: Number.NaN })])).toThrow(TypeError);
        expect(() => clusterFailures([base()], { maxExamples: 0 })).toThrow(RangeError);
    });
});
