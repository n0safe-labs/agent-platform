import { describe, expect, it } from 'vitest';
import { buildWaterfall } from './waterfall';

describe('buildWaterfall', () => {
    it('builds ordered spans and the idle gap between them', () => {
        const waterfall = buildWaterfall({
            turns: [
                { id: 'a', startTime: 0, endTime: 100 },
                { id: 'b', startTime: 150, endTime: 250 },
            ],
        });
        expect(waterfall.start).toBe(0);
        expect(waterfall.end).toBe(250);
        expect(waterfall.durationMs).toBe(250);
        expect(waterfall.spans.map((span) => span.id)).toEqual(['a', 'b']);
        expect(waterfall.spans[0].durationMs).toBe(100);
        expect(waterfall.gaps).toHaveLength(1);
        expect(waterfall.gaps[0]).toMatchObject({
            lane: 'main',
            start: 100,
            end: 150,
            durationMs: 50,
            afterSpanId: 'a',
            beforeSpanId: 'b',
        });
        expect(waterfall.totalGapMs).toBe(50);
        expect(waterfall.maxConcurrency).toBe(1);
    });

    it('detects parallel lanes and concurrency', () => {
        const waterfall = buildWaterfall({
            turns: [
                { id: 'model', kind: 'model', lane: 'model', startTime: 0, endTime: 100 },
                { id: 'tool', kind: 'tool', lane: 'tool', startTime: 0, endTime: 100 },
            ],
        });
        expect(waterfall.lanes.map((lane) => lane.id)).toEqual(['model', 'tool']);
        expect(waterfall.maxConcurrency).toBe(2);
        expect(waterfall.spans.every((span) => !span.parallel)).toBe(true);
        expect(waterfall.gaps).toEqual([]);
    });

    it('marks overlapping spans in the same lane as parallel', () => {
        const waterfall = buildWaterfall({
            turns: [
                { id: 'first', startTime: 0, endTime: 100 },
                { id: 'second', startTime: 50, endTime: 150 },
            ],
        });
        expect(waterfall.spans.every((span) => span.parallel)).toBe(true);
        expect(waterfall.maxConcurrency).toBe(2);
        expect(waterfall.gaps).toEqual([]);
    });

    it('does not treat touching intervals as parallel or gapped', () => {
        const waterfall = buildWaterfall({
            turns: [
                { id: 'first', startTime: 0, endTime: 100 },
                { id: 'second', startTime: 100, endTime: 200 },
            ],
        });
        expect(waterfall.spans.every((span) => span.parallel)).toBe(false);
        expect(waterfall.maxConcurrency).toBe(1);
        expect(waterfall.gaps).toEqual([]);
    });

    it('marks retries and accumulates waits', () => {
        const waterfall = buildWaterfall({
            turns: [
                { id: 'first', startTime: 0, endTime: 100 },
                { id: 'retry-turn', startTime: 130, endTime: 150, attempt: 2 },
            ],
            events: [
                { type: 'wait', at: 100, endAt: 120 },
                { type: 'retry', at: 150, endAt: 160, attempt: 2 },
            ],
        });
        const retryTurn = waterfall.spans.find((span) => span.id === 'retry-turn');
        expect(retryTurn?.kind).toBe('retry');
        expect(retryTurn?.attempt).toBe(2);
        expect(waterfall.retryCount).toBe(2);
        expect(waterfall.totalWaitMs).toBe(20);
        expect(waterfall.spans.find((span) => span.kind === 'wait')?.durationMs).toBe(20);
        expect(waterfall.gaps.map((gap) => [gap.start, gap.end])).toEqual([[120, 130]]);
    });

    it('infers depth and inherits the parent lane', () => {
        const waterfall = buildWaterfall({
            turns: [
                { id: 'root', lane: 'worker', startTime: 0, endTime: 100 },
                { id: 'child', parentId: 'root', startTime: 10, endTime: 90 },
                { id: 'grandchild', parentId: 'child', startTime: 20, endTime: 80 },
            ],
            events: [{ id: 'mark', type: 'tool.call', parentId: 'grandchild', at: 30, endAt: 40 }],
        });
        const byId = new Map(waterfall.spans.map((span) => [span.id, span]));
        expect(byId.get('child')?.depth).toBe(1);
        expect(byId.get('grandchild')?.depth).toBe(2);
        expect(byId.get('mark')?.depth).toBe(3);
        expect(byId.get('child')?.lane).toBe('worker');
        expect(byId.get('mark')?.lane).toBe('worker');
        expect(byId.get('mark')?.kind).toBe('tool');
    });

    it('treats unknown parents as roots', () => {
        const waterfall = buildWaterfall({
            turns: [{ id: 'orphan', parentId: 'missing', startTime: 0, endTime: 10 }],
        });
        expect(waterfall.spans[0].depth).toBe(0);
        expect(waterfall.spans[0].parentId).toBe('missing');
    });

    it('rejects parent cycles, duplicate ids and negative durations', () => {
        expect(() =>
            buildWaterfall({
                turns: [
                    { id: 'a', parentId: 'b', startTime: 0, endTime: 10 },
                    { id: 'b', parentId: 'a', startTime: 0, endTime: 10 },
                ],
            }),
        ).toThrow(/cycle/);
        expect(() =>
            buildWaterfall({
                turns: [
                    { id: 'same', startTime: 0, endTime: 10 },
                    { id: 'same', startTime: 20, endTime: 30 },
                ],
            }),
        ).toThrow(/duplicate/);
        expect(() => buildWaterfall({ turns: [{ id: 'bad', startTime: 10, durationMs: -1 }] })).toThrow(RangeError);
    });

    it('filters gaps below the configured minimum', () => {
        const turns = [
            { id: 'a', startTime: 0, endTime: 100 },
            { id: 'b', startTime: 150, endTime: 200 },
        ];
        expect(buildWaterfall({ turns }).gaps).toHaveLength(1);
        expect(buildWaterfall({ turns, minGapMs: 60 }).gaps).toHaveLength(0);
    });

    it('keeps open turns as running point spans', () => {
        const waterfall = buildWaterfall({ turns: [{ id: 'open', startTime: 10 }] });
        expect(waterfall.spans[0]).toMatchObject({ start: 10, end: 10, durationMs: 0, status: 'running' });
        expect(waterfall.lanes[0].durationMs).toBe(0);
    });

    it('honours explicit overall bounds and event-only input', () => {
        const waterfall = buildWaterfall({
            events: [
                { type: 'phase.start', at: 50 },
                { type: 'phase.end', at: 80 },
            ],
            startTime: 0,
            endTime: 100,
        });
        expect(waterfall.start).toBe(0);
        expect(waterfall.end).toBe(100);
        expect(waterfall.durationMs).toBe(100);
        expect(waterfall.spans.map((span) => span.kind)).toEqual(['phase', 'phase']);
    });

    it('returns an empty waterfall without spans', () => {
        expect(buildWaterfall({})).toMatchObject({
            start: 0,
            end: 0,
            durationMs: 0,
            spans: [],
            gaps: [],
            lanes: [],
            maxConcurrency: 0,
        });
    });
});
