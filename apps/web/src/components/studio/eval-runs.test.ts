import { describe, expect, it } from 'vitest';
import { filterRuns, runOutcome, runsToCsv, valueText, type EvalRun } from './eval-runs';

const run = (key: string, suiteKey: string, failed: number | undefined): EvalRun => ({
    key,
    scope: 'global',
    suiteKey,
    summary:
        failed === undefined
            ? undefined
            : { cases: [], passed: 1 - failed, failed, total: 1, passRate: failed ? 0 : 1, score: failed ? 0 : 1 },
});

describe('eval run filters', () => {
    const runs = [run('a', 'checkout', 0), run('b', 'checkout', 2), run('c', 'search', 0), run('d', 'search', undefined)];

    it('filters by suite and outcome', () => {
        expect(filterRuns(runs, { suiteKey: 'checkout' }).map((entry) => entry.key)).toEqual(['a', 'b']);
        expect(filterRuns(runs, { outcome: 'fail' }).map((entry) => entry.key)).toEqual(['b']);
        expect(filterRuns(runs, { suiteKey: 'search', outcome: 'pass' }).map((entry) => entry.key)).toEqual(['c']);
        expect(filterRuns(runs)).toHaveLength(4);
    });

    it('treats a run without a summary as unscored', () => {
        expect(runOutcome(run('d', 'search', undefined))).toBe('unscored');
        expect(runOutcome(run('b', 'checkout', 1))).toBe('fail');
        expect(runOutcome(run('a', 'checkout', 0))).toBe('pass');
    });

    it('clips long check values', () => {
        expect(valueText({ a: 1 })).toBe('{"a":1}');
        expect(valueText('x'.repeat(200))).toHaveLength(121);
        expect(valueText(undefined)).toBe('undefined');
    });
});

describe('run CSV export', () => {
    const exported = {
        ...run('a', 'checkout', 0),
        harness: 'native-agent',
        model: 'opus',
        variant: 'alpha',
        updatedAt: '2026-11-15T10:00:00.000Z',
    };

    it('writes one header and one row per run', () => {
        const lines = runsToCsv([exported]).split('\n');
        expect(lines[0]).toBe('suite,case,score,outcome,harness,model,variant,date');
        expect(lines[1]).toBe('checkout,,1,pass,native-agent,opus,alpha,2026-11-15T10:00:00.000Z');
    });

    it('quotes separators, escapes quotes and keeps formulas inert', () => {
        expect(runsToCsv([{ ...run('b', 'check,out"x', 1), caseKey: '=cmd()' }])).toContain('"check,out""x"');
        expect(runsToCsv([{ ...run('b', 'suite', 1), caseKey: '=cmd()' }])).toContain(',\'=cmd(),');
    });
});
