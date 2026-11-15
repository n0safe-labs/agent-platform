import { describe, expect, it } from 'vitest';
import type { TestRun } from '@/lib/quality';
import { evalTrends, scoreOf, suiteOf } from './trend-data';

const run = (overrides: Partial<TestRun>): TestRun => ({
    id: 'r',
    command: 'bun test src/checkout.test.ts',
    at: '2026-11-15T10:00:00.000Z',
    framework: 'vitest',
    tests: [],
    passed: 3,
    failed: 0,
    named: false,
    output: '',
    ...overrides,
});

describe('suite and score', () => {
    it('uses the test target when there is one, else the runner', () => {
        expect(suiteOf(run({}))).toBe('src/checkout.test.ts');
        expect(suiteOf(run({ command: 'pytest -q ./tests/test_api.py' }))).toBe('./tests/test_api.py');
        expect(suiteOf(run({ command: 'vitest run', framework: 'vitest' }))).toBe('vitest');
        expect(suiteOf(run({ command: 'make test', framework: 'test' }))).toBe('test');
    });

    it('reports a share only when counts exist', () => {
        expect(scoreOf({ passed: 3, failed: 1 })).toBeCloseTo(0.75);
        expect(scoreOf({ passed: 0, failed: 2 })).toBe(0);
        expect(scoreOf({ passed: 0, failed: 0 })).toBeNull();
    });
});

describe('eval trends', () => {
    const runs = [
        run({ id: 'a', at: '2026-11-15T09:00:00.000Z', passed: 8, failed: 2 }),
        run({ id: 'b', at: '2026-11-15T10:00:00.000Z', passed: 10, failed: 0 }),
        run({ id: 'c', at: '2026-11-15T11:00:00.000Z', command: 'pytest tests/test_api.py', passed: 1, failed: 1 }),
        run({ id: 'd', at: '2026-11-15T12:00:00.000Z', command: 'pytest tests/test_api.py', passed: 4, failed: 0 }),
    ];

    it('groups per suite, oldest first', () => {
        const trends = evalTrends(runs);
        expect(trends.map((trend) => trend.suite)).toEqual(['tests/test_api.py', 'src/checkout.test.ts']);
        expect(trends[1]!.points.map((point) => point.id)).toEqual(['a', 'b']);
    });

    it('marks pass and fail runs and computes the latest score and delta', () => {
        const [api, checkout] = evalTrends(runs);
        expect(api!.points.map((point) => point.status)).toEqual(['fail', 'pass']);
        expect(api!.latest).toBe(1);
        expect(api!.delta).toBeCloseTo(0.5);
        expect(checkout!.latest).toBe(1);
        expect(checkout!.delta).toBeCloseTo(0.2);
    });

    it('keeps only the last N runs per suite', () => {
        const many = Array.from({ length: 25 }, (_, index) =>
            run({ id: `r${index}`, at: new Date(Date.UTC(2026, 10, 15, 0, index)).toISOString(), passed: index % 2 ? 1 : 2, failed: index % 2 }),
        );
        const [trend] = evalTrends(many);
        expect(trend!.points).toHaveLength(20);
        expect(trend!.points[0]!.id).toBe('r5');
        expect(trend!.points[19]!.id).toBe('r24');
    });

    it('has no score or delta for a run without counts', () => {
        const [trend] = evalTrends([run({ passed: 0, failed: 0 })]);
        expect(trend!.latest).toBeNull();
        expect(trend!.delta).toBeNull();
        expect(trend!.passRate).toBeNull();
        expect(trend!.points[0]!.status).toBe('unknown');
    });
});
