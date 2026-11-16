import { describe, expect, it } from 'vitest';
import { firstRowOfTurn, scrollToRow, stackRows, turnAnchors, turnAt, windowFor } from './transcript-window';

describe('transcript windowing', () => {
    const keys = Array.from({ length: 20 }, (_, index) => `row-${index}`);
    const heights = new Map(keys.map((key) => [key, 50]));

    it('stacks measured rows and falls back to the estimate', () => {
        const { offsets, total } = stackRows(['a', 'b', 'c'], new Map([['b', 120]]), 40);
        expect(offsets).toEqual([0, 40, 160]);
        expect(total).toBe(200);
    });

    it('renders the viewport plus overscan, never the whole 5k list', () => {
        const { offsets, sizes, total } = stackRows(keys, heights);
        expect(windowFor(offsets, sizes, total, 0, 100, 2)).toEqual({ start: 0, end: 4 });
        expect(windowFor(offsets, sizes, total, 400, 100, 1)).toEqual({ start: 7, end: 11 });
        const huge = stackRows(Array.from({ length: 5000 }, (_, i) => `r${i}`), new Map(), 50);
        const slice = windowFor(huge.offsets, huge.sizes, huge.total, 100_000, 800, 4);
        expect(slice.end - slice.start).toBeLessThan(40);
    });

    it('clamps at both ends and handles an empty list', () => {
        const { offsets, sizes, total } = stackRows(keys, heights);
        expect(windowFor([], [], 0, 0, 500)).toEqual({ start: 0, end: 0 });
        expect(windowFor(offsets, sizes, total, 0, 5000, 4)).toEqual({ start: 0, end: 20 });
        expect(windowFor(offsets, sizes, total, 50_000, 500, 4)).toEqual({ start: 15, end: 20 });
        expect(scrollToRow(offsets, 3)).toBe(142);
        expect(scrollToRow(offsets, 999)).toBe(0);
    });

    it('finds the turn for a timestamp and the first row of a turn', () => {
        const turns = turnAnchors([
            { id: 't1', startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:01:00.000Z' },
            { id: 't2', startedAt: '2026-01-01T00:02:00.000Z' },
        ]);
        expect(turns.map((turn) => turn.label)).toEqual(['Turn 1', 'Turn 2']);
        expect(turnAt([{ id: 't1', startedAt: '2026-01-01T00:00:00.000Z' }, { id: 't2', startedAt: '2026-01-01T00:02:00.000Z' }], '2026-01-01T00:01:30.000Z')).toBe('t1');
        expect(turnAt([{ id: 't1', startedAt: '2026-01-01T00:00:00.000Z' }, { id: 't2', startedAt: '2026-01-01T00:02:00.000Z' }], '2026-01-01T00:03:00.000Z')).toBe('t2');
        expect(turnAt([{ id: 't1', startedAt: '2026-01-01T00:00:00.000Z' }], '2025-12-31T23:00:00.000Z')).toBeNull();
        const turnOf = new Map([['a', 't1'], ['b', 't2'], ['c', 't2']]);
        expect(firstRowOfTurn(['a', 'b', 'c'], turnOf, 't2')).toBe(1);
        expect(firstRowOfTurn(['a'], turnOf, 'missing')).toBe(-1);
    });
});
