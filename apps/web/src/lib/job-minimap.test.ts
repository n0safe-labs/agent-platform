import { describe, expect, it } from 'vitest';
import { bucketAtRatio, bucketCountFor, densityBuckets, densityScale, jumpIndexForBucket } from './job-minimap';
import type { TranscriptItem } from './session';

const text = (key: string): TranscriptItem => ({ kind: 'text', key, at: '2026-01-01T00:00:00.000Z', text: key });
const tool = (key: string, isError = false): TranscriptItem => ({
    kind: 'tool',
    key,
    at: '2026-01-01T00:00:00.000Z',
    tool: { kind: 'tool', id: key, name: 'run_command', status: 'done', startedAt: '2026-01-01T00:00:00.000Z', isError },
});
const notice = (key: string, tone: 'err' | 'info'): TranscriptItem => ({
    kind: 'notice',
    key,
    at: '2026-01-01T00:00:00.000Z',
    event: {} as never,
    type: 'job.validating',
    title: key,
    tone,
    message: null,
});

describe('minimap bucketing', () => {
    it('puts every item in exactly one bucket', () => {
        const items = [text('m1'), tool('t1'), notice('n1', 'info'), text('m2'), tool('t2', true), text('m3')];
        const buckets = densityBuckets(items, 4);
        expect(buckets).toHaveLength(4);
        expect(buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(items.length);
        expect(buckets.map((bucket) => bucket.from)).toEqual([0, 1, 3, 4]);
        expect(buckets.reduce((sum, bucket) => sum + bucket.tools, 0)).toBe(2);
    });

    it('counts failures and markers where they land', () => {
        const buckets = densityBuckets([tool('ok'), tool('bad', true), notice('err', 'err'), text('m')], 2);
        expect(buckets[0]).toMatchObject({ errors: 1, tools: 2, count: 2 });
        expect(buckets[1]).toMatchObject({ errors: 1, messages: 1, count: 2 });
    });

    it('clamps a click ratio to a real bucket', () => {
        const buckets = densityBuckets([text('a'), text('b'), text('c')], 3);
        expect(bucketAtRatio(buckets, 0)?.index).toBe(0);
        expect(bucketAtRatio(buckets, 1.4)?.index).toBe(2);
        expect(bucketAtRatio(buckets, Number.NaN)?.index).toBe(0);
        expect(bucketAtRatio([], 0.5)).toBeNull();
    });

    it('jumps to the first populated row and scales zoom by bar count', () => {
        const buckets = densityBuckets([text('a'), text('b')], 4);
        expect(jumpIndexForBucket(buckets, 3)).toBe(1);
        expect(jumpIndexForBucket([], 0)).toBeNull();
        expect(bucketCountFor(1)).toBe(16);
        expect(bucketCountFor(8)).toBe(128);
        expect(densityScale(buckets)).toBe(1);
    });
});
