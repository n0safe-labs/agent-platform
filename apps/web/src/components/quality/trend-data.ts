import type { TestRun } from '@/lib/quality';

/**
 * Score trend over the eval runs a job recorded. A suite is the test target of the command when there is one, else
 * the runner. Pure: the page supplies runs and the component draws them; no chart library and no new endpoint.
 */

export type TrendStatus = 'pass' | 'fail' | 'unknown';

export interface TrendPoint {
    id: string;
    at: string;
    /** Passed share of the counted tests, 0..1; null when the output carried no counts. */
    score: number | null;
    passed: number;
    failed: number;
    status: TrendStatus;
}

export interface SuiteTrend {
    suite: string;
    /** Oldest to newest, at most `limit`. */
    points: TrendPoint[];
    /** Newest scored run; null when no run in the window carried counts. */
    latest: number | null;
    /** Latest score minus the previous scored run, so a single-run suite has no delta. */
    delta: number | null;
    /** Passed tests over counted tests across the window. */
    passRate: number | null;
    lastAt: string;
}

/** The test target in the command (`src/checkout.test.ts`, `./internal/api`), else the runner name. */
export function suiteOf(run: Pick<TestRun, 'command' | 'framework'>): string {
    const words = run.command.trim().split(/\s+/);
    const target = words.find((word) => !word.startsWith('-') && (word.includes('/') || /\.(?:test|spec)\./.test(word)));
    return target ?? (run.framework.trim() || 'test');
}

export function scoreOf(run: Pick<TestRun, 'passed' | 'failed'>): number | null {
    const counted = run.passed + run.failed;
    return counted > 0 ? run.passed / counted : null;
}

const statusOf = (run: Pick<TestRun, 'passed' | 'failed'>): TrendStatus => (run.failed > 0 ? 'fail' : run.passed > 0 ? 'pass' : 'unknown');

export function evalTrends(runs: ReadonlyArray<TestRun>, limit = 20): SuiteTrend[] {
    const bySuite = new Map<string, TestRun[]>();
    for (const run of runs) {
        const suite = suiteOf(run);
        bySuite.set(suite, [...(bySuite.get(suite) ?? []), run]);
    }
    const window = Math.max(1, limit);
    return [...bySuite.entries()]
        .map(([suite, entries]) => {
            const points: TrendPoint[] = [...entries]
                .sort((a, b) => a.at.localeCompare(b.at))
                .slice(-window)
                .map((run) => ({ id: run.id, at: run.at, score: scoreOf(run), passed: run.passed, failed: run.failed, status: statusOf(run) }));
            const scored = points.filter((point) => point.score !== null);
            const latest = scored.length ? scored[scored.length - 1]!.score : null;
            const previous = scored.length > 1 ? scored[scored.length - 2]!.score : null;
            const passed = points.reduce((sum, point) => sum + point.passed, 0);
            const failed = points.reduce((sum, point) => sum + point.failed, 0);
            return {
                suite,
                points,
                latest,
                delta: latest !== null && previous !== null ? latest - previous : null,
                passRate: passed + failed > 0 ? passed / (passed + failed) : null,
                lastAt: points[points.length - 1]?.at ?? '',
            };
        })
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.suite.localeCompare(b.suite));
}
