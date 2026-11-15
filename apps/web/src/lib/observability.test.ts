import { describe, expect, it } from 'vitest';
import {
    buildRunMap,
    clusterFailures,
    costPerSuccess,
    forecastCosts,
    jobsSince,
    scoreJobs,
    type ActiveRun,
    type ObservabilityJob,
} from './observability';

const job = (input: Partial<ObservabilityJob> & Pick<ObservabilityJob, 'id' | 'state'>): ObservabilityJob => ({
    repositoryFullName: 'acme/api',
    createdAt: '2026-01-10T08:00:00.000Z',
    ...input,
});

describe('scoreJobs', () => {
    it('counts states and rates over finished jobs only', () => {
        const score = scoreJobs([
            job({ id: 'a', state: 'SUCCEEDED', durationMs: 1000 }),
            job({ id: 'b', state: 'SUCCEEDED', durationMs: 3000 }),
            job({ id: 'c', state: 'FAILED', durationMs: 2000 }),
            job({ id: 'd', state: 'RUNNING' }),
            job({ id: 'e', state: 'QUEUED' }),
            job({ id: 'f', state: 'CANCELLED', durationMs: 500 }),
        ]);
        expect(score.total).toBe(6);
        expect(score.finished).toBe(4);
        expect(score.succeeded).toBe(2);
        expect(score.failed).toBe(1);
        expect(score.cancelled).toBe(1);
        expect(score.active).toBe(1);
        expect(score.queued).toBe(1);
        expect(score.successRate).toBeCloseTo(2 / 4);
        expect(score.failureRate).toBeCloseTo(1 / 4);
        expect(score.durationSamples).toBe(4);
        expect(score.medianDurationMs).toBe(1500);
        expect(score.averageDurationMs).toBe(1625);
    });

    it('returns zero rates when nothing finished, and is safe on an empty list', () => {
        const score = scoreJobs([job({ id: 'a', state: 'RUNNING' })]);
        expect(score.successRate).toBe(0);
        expect(score.failureRate).toBe(0);
        expect(score.medianDurationMs).toBeNull();
        expect(score.averageDurationMs).toBeNull();
        expect(scoreJobs([])).toMatchObject({ total: 0, finished: 0, successRate: 0, failureRate: 0 });
    });

    it('derives a missing duration from started/finished timestamps', () => {
        const score = scoreJobs([
            job({ id: 'a', state: 'SUCCEEDED', startedAt: '2026-01-10T08:00:00.000Z', finishedAt: '2026-01-10T08:00:10.000Z' }),
        ]);
        expect(score.medianDurationMs).toBe(10_000);
        expect(score.averageDurationMs).toBe(10_000);
    });
});

describe('costPerSuccess', () => {
    it('divides spend by successes and refuses zero', () => {
        expect(costPerSuccess(10, 4)).toBe(2.5);
        expect(costPerSuccess(10, 0)).toBeNull();
        expect(costPerSuccess(0, 4)).toBeNull();
        expect(costPerSuccess(null, 4)).toBeNull();
    });
});

describe('clusterFailures', () => {
    it('groups by failure kind, repository and model, worst first', () => {
        const clusters = clusterFailures([
            job({ id: 'a', state: 'FAILED', failureKind: 'timeout', agentModel: 'm1', finishedAt: '2026-01-10T09:00:00.000Z' }),
            job({ id: 'b', state: 'FAILED', failureKind: 'timeout', agentModel: 'm1', finishedAt: '2026-01-10T10:00:00.000Z' }),
            job({ id: 'c', state: 'FAILED', failureKind: 'timeout', agentModel: 'm2', repositoryFullName: 'acme/web' }),
            job({ id: 'd', state: 'FAILED', failureKind: 'agent_failure', agentModel: 'm1' }),
            job({ id: 'e', state: 'SUCCEEDED' }),
        ]);
        expect(clusters).toHaveLength(3);
        expect(clusters[0]).toMatchObject({ failureKind: 'timeout', model: 'm1', repository: 'acme/api', count: 2 });
        expect(clusters[0].lastAt).toBe('2026-01-10T10:00:00.000Z');
        expect(clusters[0].examples.map((entry) => entry.id)).toEqual(['a', 'b']);
        expect(clusters[1]).toMatchObject({ failureKind: 'timeout', model: 'm2', repository: 'acme/web', count: 1 });
    });

    it('ignores a null failure kind on a successful job', () => {
        expect(clusterFailures([job({ id: 'a', state: 'SUCCEEDED', failureKind: null })])).toEqual([]);
    });

    it('keeps at most three examples per cluster', () => {
        const jobs = Array.from({ length: 5 }, (_, index) => job({ id: `j${index}`, state: 'FAILED', failureKind: 'timeout' }));
        expect(clusterFailures(jobs)[0].examples).toHaveLength(3);
    });
});

describe('forecastCosts', () => {
    it('projects the month from the days already spent', () => {
        const now = new Date('2026-01-10T12:00:00.000Z');
        const forecast = forecastCosts(
            {
                currency: 'USD',
                totals: { costUsd: 100 },
                byDay: Array.from({ length: 10 }, (_, index) => ({ day: `2026-01-${String(index + 1).padStart(2, '0')}`, costUsd: 10 })),
                byProject: [],
                budgetsConfigured: false,
            },
            now,
        );
        expect(forecast.daysElapsed).toBe(10);
        expect(forecast.daysInMonth).toBe(31);
        expect(forecast.daysLeft).toBe(21);
        expect(forecast.dailyAverageUsd).toBe(10);
        expect(forecast.projectedUsd).toBe(310);
        expect(forecast.budgetWarnings).toEqual([]);
    });

    it('lists over-budget projects before warning ones', () => {
        const now = new Date('2026-01-10T12:00:00.000Z');
        const forecast = forecastCosts(
            {
                currency: 'USD',
                totals: { costUsd: 50 },
                byDay: [{ day: '2026-01-10', costUsd: 5 }],
                byProject: [
                    { scope: 'github:a/b', monthCostUsd: 8, budget: 10, percent: 80, state: 'warn' },
                    { scope: 'github:c/d', monthCostUsd: 12, budget: 10, percent: 120, state: 'over' },
                    { scope: 'github:e/f', monthCostUsd: 1, budget: 10, percent: 10, state: 'ok' },
                    { scope: 'github:g/h', monthCostUsd: 3, budget: null, percent: null, state: 'ok' },
                ],
                budgetsConfigured: true,
            },
            now,
        );
        expect(forecast.budgetWarnings.map((entry) => entry.scope)).toEqual(['github:c/d', 'github:a/b']);
        expect(forecast.budgetWarnings[0]).toMatchObject({ spentUsd: 12, budgetUsd: 10, percent: 120, state: 'over' });
    });
});

describe('buildRunMap', () => {
    const active = (input: Partial<ActiveRun> & Pick<ActiveRun, 'jobId' | 'project' | 'state'>): ActiveRun => ({
        ref: 'acme/api#1',
        title: 'A job',
        repository: 'acme/api',
        touched: [],
        claimed: [],
        parentJobId: null,
        startedAt: '2026-01-10T10:00:00.000Z',
        ...input,
    });

    it('groups by project then state and enriches from the recent list', () => {
        const now = new Date('2026-01-10T10:05:00.000Z').getTime();
        const groups = buildRunMap(
            [
                active({ jobId: 'a', project: 'github:acme', state: 'RUNNING' }),
                active({ jobId: 'b', project: 'github:acme', state: 'QUEUED' }),
                active({ jobId: 'c', project: 'jira:portal', state: 'RUNNING' }),
            ],
            [
                job({ id: 'a', state: 'RUNNING', agentProvider: 'claude', agentModel: 'sonnet', issueUrl: 'https://example.test/1' }),
                job({ id: 'child-1', state: 'RUNNING', parentJobId: 'a' }),
                job({ id: 'child-2', state: 'RUNNING', parentJobId: 'a' }),
            ],
            now,
        );
        expect(groups).toHaveLength(2);
        expect(groups[0].project).toBe('github:acme');
        expect(groups[0].count).toBe(2);
        expect(groups[0].states.map((state) => state.state)).toEqual(['RUNNING', 'QUEUED']);
        expect(groups[0].states[0].runs[0]).toMatchObject({
            jobId: 'a',
            provider: 'claude',
            model: 'sonnet',
            children: 2,
            elapsedMs: 5 * 60 * 1000,
            issueUrl: 'https://example.test/1',
        });
    });

    it('keeps unknown states last and tolerates a missing start', () => {
        const groups = buildRunMap(
            [active({ jobId: 'a', project: 'p', state: 'RUNNING' }), active({ jobId: 'b', project: 'p', state: 'ODD_STATE', startedAt: null })],
            [],
        );
        expect(groups[0].states.map((state) => state.state)).toEqual(['RUNNING', 'ODD_STATE']);
        expect(groups[0].states.find((state) => state.state === 'ODD_STATE')?.runs[0]).toMatchObject({ elapsedMs: null, provider: null, children: 0 });
        expect(groups[0].states.find((state) => state.state === 'RUNNING')?.runs[0].elapsedMs).not.toBeNull();
    });
});

describe('jobsSince', () => {
    it('keeps jobs created in the window', () => {
        expect(jobsSince([job({ id: 'a', state: 'SUCCEEDED' }), job({ id: 'b', state: 'SUCCEEDED', createdAt: '2025-12-01T00:00:00.000Z' })], '2026-01-01T00:00:00.000Z').map((entry) => entry.id)).toEqual(['a']);
    });
});
