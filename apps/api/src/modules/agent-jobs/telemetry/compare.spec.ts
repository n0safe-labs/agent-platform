import { describe, expect, it } from 'vitest';
import { compareRunSummaries, type RunSummary } from './compare';

const summary = (overrides: Partial<RunSummary> = {}): RunSummary => ({
    runId: 'run',
    cost: 10,
    inputTokens: 100,
    outputTokens: 50,
    durationMs: 1_000,
    ...overrides,
});

describe('compareRunSummaries', () => {
    it('diffs cost, tokens and duration', () => {
        const comparison = compareRunSummaries(
            summary({ runId: 'a', cost: 10, inputTokens: 100, outputTokens: 50, durationMs: 1_000 }),
            summary({ runId: 'b', cost: 15, inputTokens: 80, outputTokens: 70, durationMs: 1_200 }),
        );
        expect(comparison.runA).toBe('a');
        expect(comparison.runB).toBe('b');
        expect(comparison.cost).toMatchObject({ a: 10, b: 15, delta: 5, percentChange: 50, direction: 'up' });
        expect(comparison.tokens.input).toMatchObject({ delta: -20, percentChange: -20, direction: 'down' });
        expect(comparison.tokens.output).toMatchObject({ delta: 20, percentChange: 40, direction: 'up' });
        expect(comparison.tokens.total).toMatchObject({ a: 150, b: 150, delta: 0, direction: 'same' });
        expect(comparison.duration.delta).toBe(200);
    });

    it('reports a null percent change when the baseline is zero', () => {
        expect(compareRunSummaries(summary({ cost: 0 }), summary({ cost: 5 })).cost.percentChange).toBeNull();
        expect(compareRunSummaries(summary({ cost: 0 }), summary({ cost: 0 })).cost.percentChange).toBe(0);
    });

    it('diffs the tool mix', () => {
        const comparison = compareRunSummaries(
            summary({ toolCalls: { search: 2, edit: 1 } }),
            summary({ toolCalls: { search: 3, read: 1 } }),
        );
        expect(comparison.toolMix.added).toEqual(['read']);
        expect(comparison.toolMix.removed).toEqual(['edit']);
        expect(comparison.toolMix.changed).toEqual([{ tool: 'search', a: 2, b: 3, delta: 1 }]);
        expect(comparison.toolMix.b).toEqual({ search: 3, read: 1 });
    });

    it('diffs failures as a multiset', () => {
        const comparison = compareRunSummaries(
            summary({ failures: ['timeout', 'timeout', 'lint'] }),
            summary({ failures: ['timeout', 'compile', 'compile'] }),
        );
        expect(comparison.failures).toMatchObject({
            a: 3,
            b: 3,
            delta: 0,
            added: ['compile'],
            resolved: ['lint', 'timeout'],
            persisting: ['timeout'],
        });
    });

    it('diffs touched files', () => {
        const comparison = compareRunSummaries(
            summary({ files: ['a.ts', 'b.ts'] }),
            summary({ files: ['b.ts', 'c.ts'] }),
        );
        expect(comparison.files).toEqual({
            a: 2,
            b: 2,
            added: ['c.ts'],
            removed: ['a.ts'],
            common: ['b.ts'],
        });
    });

    it('compares prompt/harness/model version tags', () => {
        const comparison = compareRunSummaries(
            summary({ versions: { prompt: 'p1', harness: 'h1', model: 'm1' } }),
            summary({ versions: { prompt: 'p2', harness: 'h1', model: 'm1' } }),
        );
        expect(comparison.versions.changed).toEqual(['prompt']);
        expect(comparison.versions.same).toBe(false);
        expect(comparison.versions.a.prompt).toBe('p1');
        expect(comparison.versions.b.prompt).toBe('p2');
    });

    it('flags every worsening dimension as a regression', () => {
        const comparison = compareRunSummaries(
            summary({ cost: 1, inputTokens: 10, outputTokens: 10, durationMs: 100, failures: [] }),
            summary({ cost: 2, inputTokens: 20, outputTokens: 10, durationMs: 200, failures: ['boom'] }),
        );
        expect(comparison.regressions).toEqual(['cost', 'tokens', 'duration', 'failures']);
    });

    it('does not flag improvements or unchanged runs', () => {
        expect(compareRunSummaries(summary(), summary({ cost: 5, durationMs: 500 })).regressions).toEqual([]);
        expect(compareRunSummaries(summary(), summary()).regressions).toEqual([]);
    });

    it('rejects invalid summaries', () => {
        expect(() => compareRunSummaries(summary({ cost: Number.NaN }), summary())).toThrow(TypeError);
        expect(() => compareRunSummaries(summary(), summary({ durationMs: -1 }))).toThrow(RangeError);
    });
});
