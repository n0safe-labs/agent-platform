import { describe, expect, it } from 'vitest';
import { compareEvalRuns, evaluateGoldenSuite, type GoldenCase } from './golden-eval';

const equality = (path: string) => ({ type: 'equals' as const, path, expected: true });

describe('evaluateGoldenSuite', () => {
    it('evaluates every supported check kind', () => {
        const cases: GoldenCase[] = [
            {
                id: 'answer',
                checks: [
                    { type: 'equals', path: 'value', expected: 42 },
                    { type: 'contains', path: 'text', value: 'hello' },
                    { type: 'regex', path: 'text', pattern: 'wor\\w+', flags: 'i' },
                    { type: 'exists', path: 'meta.ok' },
                    { type: 'number', path: 'score', min: 0.8, max: 1 },
                ],
            },
        ];
        const suite = evaluateGoldenSuite(cases, {
            answer: { output: { value: 42, text: 'hello world', meta: { ok: true }, score: 0.9 } },
        });
        expect(suite.cases[0]).toMatchObject({ passed: true, score: 1, missing: false });
        expect(suite.cases[0].checks.every((check) => check.passed)).toBe(true);
        expect(suite).toMatchObject({ passed: 1, failed: 0, total: 1, passRate: 1, score: 1 });
    });

    it('computes a weighted check score and honours minScore', () => {
        const cases: GoldenCase[] = [
            {
                id: 'partial',
                checks: [
                    { type: 'equals', path: 'a', expected: 1 },
                    { type: 'equals', path: 'b', expected: 2, weight: 3 },
                ],
            },
        ];
        const failed = evaluateGoldenSuite(cases, { partial: { output: { a: 1, b: 0 } } });
        expect(failed.cases[0].score).toBe(0.25);
        expect(failed.cases[0].passed).toBe(false);

        const tolerated = evaluateGoldenSuite([{ ...cases[0], minScore: 0.25 }], { partial: { output: { a: 1, b: 0 } } });
        expect(tolerated.cases[0].passed).toBe(true);
    });

    it('reads nested paths and array indexes', () => {
        const suite = evaluateGoldenSuite(
            [
                {
                    id: 'nested',
                    checks: [
                        { type: 'equals', path: 'items.1', expected: 'b' },
                        { type: 'contains', path: 'items', value: 'a' },
                        { type: 'number', path: 'scores.0', min: 5 },
                    ],
                },
            ],
            { nested: { output: { items: ['a', 'b'], scores: [7] } } },
        );
        expect(suite.cases[0].passed).toBe(true);
    });

    it('fails a missing output without throwing', () => {
        const suite = evaluateGoldenSuite([{ id: 'missing', checks: [{ type: 'exists', path: 'x' }] }], {});
        expect(suite.cases[0]).toMatchObject({ caseId: 'missing', passed: false, score: 0, missing: true, checks: [] });
        expect(suite.score).toBe(0);
    });

    it('weights cases inside the suite score', () => {
        const cases: GoldenCase[] = [
            { id: 'a', weight: 1, checks: [equality('ok')] },
            { id: 'b', weight: 3, checks: [equality('ok')] },
        ];
        const suite = evaluateGoldenSuite(cases, { a: { output: { ok: false } }, b: { output: { ok: true } } });
        expect(suite.score).toBe(0.75);
        expect(suite.passRate).toBe(0.5);
    });

    it('carries cost, duration, token and version metadata', () => {
        const suite = evaluateGoldenSuite(
            [{ id: 'meta', versions: { prompt: ' p1 ', harness: 'h1' }, checks: [equality('ok')] }],
            { meta: { output: { ok: true }, cost: 0.5, durationMs: 250, tokens: 100 } },
        );
        expect(suite.cases[0]).toMatchObject({
            cost: 0.5,
            durationMs: 250,
            tokens: 100,
            versions: { prompt: 'p1', harness: 'h1' },
        });
    });

    it('treats an empty suite as vacuously passing', () => {
        expect(evaluateGoldenSuite([], {})).toMatchObject({ total: 0, passed: 0, failed: 0, passRate: 1, score: 1 });
    });

    it('validates cases, checks and metadata', () => {
        expect(() =>
            evaluateGoldenSuite(
                [
                    { id: 'dup', checks: [] },
                    { id: 'dup', checks: [] },
                ],
                {},
            ),
        ).toThrow(/duplicate/);
        expect(() =>
            evaluateGoldenSuite([{ id: 'bad', checks: [{ type: 'number', path: 'x' }] }], { bad: { output: {} } }),
        ).toThrow(TypeError);
        expect(() =>
            evaluateGoldenSuite([{ id: 'regex', checks: [{ type: 'regex', pattern: '[' }] }], { regex: { output: 'x' } }),
        ).toThrow(SyntaxError);
        expect(() =>
            evaluateGoldenSuite([{ id: 'meta', checks: [] }], { meta: { output: {}, cost: -1 } }),
        ).toThrow(RangeError);
        expect(() => evaluateGoldenSuite([{ id: 'score', minScore: 2, checks: [] }], { score: { output: '' } })).toThrow(
            RangeError,
        );
    });
});

describe('compareEvalRuns', () => {
    const cases: GoldenCase[] = [
        { id: 'a', checks: [equality('ok')] },
        { id: 'b', checks: [equality('ok')] },
        { id: 'c', checks: [equality('ok')] },
    ];

    it('reports newly failed, fixed and unchanged cases', () => {
        const baseline = evaluateGoldenSuite(cases, {
            a: { output: { ok: true } },
            b: { output: { ok: false } },
            c: { output: { ok: true } },
        });
        const current = evaluateGoldenSuite(cases, {
            a: { output: { ok: false } },
            b: { output: { ok: true } },
            c: { output: { ok: true } },
        });
        const report = compareEvalRuns(current, baseline);
        expect(report.regressed).toBe(true);
        expect(report.newlyFailed).toEqual(['a']);
        expect(report.fixed).toEqual(['b']);
        expect(report.reasons).toEqual(['new-failures']);
        expect(report.cases.map((row) => [row.caseId, row.status])).toEqual([
            ['a', 'regressed'],
            ['b', 'fixed'],
            ['c', 'unchanged'],
        ]);
    });

    it('flags a score drop even when no case flips to failed', () => {
        const tolerant: GoldenCase[] = [
            {
                id: 'soft',
                minScore: 0.5,
                checks: [equality('a'), equality('b')],
            },
        ];
        const baseline = evaluateGoldenSuite(tolerant, { soft: { output: { a: true, b: true } } });
        const current = evaluateGoldenSuite(tolerant, { soft: { output: { a: true, b: false } } });
        const report = compareEvalRuns(current, baseline);
        expect(report.regressed).toBe(true);
        expect(report.reasons).toEqual(['score-drop']);
        expect(report.scoreDelta).toBe(-0.5);
        expect(compareEvalRuns(current, baseline, { tolerance: 0.6 }).regressed).toBe(false);
    });

    it('tracks added and removed cases', () => {
        const baseline = evaluateGoldenSuite([cases[0], cases[1]], {
            a: { output: { ok: true } },
            b: { output: { ok: false } },
        });
        const current = evaluateGoldenSuite([cases[0], cases[2]], {
            a: { output: { ok: true } },
            c: { output: { ok: true } },
        });
        const report = compareEvalRuns(current, baseline);
        expect(report.added).toEqual(['c']);
        expect(report.removed).toEqual(['b']);
        expect(report.cases.find((row) => row.caseId === 'b')).toMatchObject({
            status: 'removed',
            baselineScore: 0,
            currentScore: null,
        });
        expect(report.regressed).toBe(false);
    });

    it('keeps still-failing cases out of the regression flag', () => {
        const baseline = evaluateGoldenSuite([cases[0]], { a: { output: { ok: false } } });
        const current = evaluateGoldenSuite([cases[0]], { a: { output: { ok: false } } });
        const report = compareEvalRuns(current, baseline);
        expect(report.cases[0].status).toBe('still-failing');
        expect(report.regressed).toBe(false);
        expect(report.newlyFailed).toEqual([]);
    });
});
