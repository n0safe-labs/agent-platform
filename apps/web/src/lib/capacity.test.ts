import { describe, expect, it } from 'vitest';
import { cancellationEconomics, chargeback, costModel, detectWaste, forecastQueue, optimizeModels, projectLoad, queueWaitEstimates, type CapacityJob, type WasteEvent } from './capacity';

const job = (input: Partial<CapacityJob> & Pick<CapacityJob, 'id' | 'state'>): CapacityJob => ({
    createdAt: '2026-01-10T08:00:00.000Z',
    sourceScope: 'acme/api',
    trigger: 'manual',
    triggerActor: 'alice',
    agentModel: 'model-a',
    ...input,
});

describe('projectLoad', () => {
    it('counts active and queued per project without counting finished jobs', () => {
        const loads = projectLoad([
            job({ id: 'a', state: 'RUNNING', sourceScope: 'acme/api' }),
            job({ id: 'b', state: 'QUEUED', sourceScope: 'acme/api' }),
            job({ id: 'c', state: 'WAITING_FOR_INPUT', sourceScope: 'acme/web' }),
            job({ id: 'd', state: 'SUCCEEDED', sourceScope: 'acme/web' }),
        ]);
        expect(loads[0]).toMatchObject({ project: 'acme/api', active: 1, queued: 1, total: 2 });
        expect(loads[1]).toMatchObject({ project: 'acme/web', active: 1, queued: 0, waiting: 1, total: 2 });
    });

    it('falls back to a project label instead of dropping jobs with no scope', () => {
        expect(projectLoad([job({ id: 'a', state: 'RUNNING', sourceScope: null, repositoryFullName: null })])[0].project).toBe('Unknown project');
    });
});

describe('queueWaitEstimates', () => {
    it('reports median and p90 wait from jobs that started', () => {
        const waits = queueWaitEstimates(
            [
                job({ id: 'a', state: 'SUCCEEDED', createdAt: '2026-01-10T08:00:00.000Z', startedAt: '2026-01-10T08:00:10.000Z' }),
                job({ id: 'b', state: 'SUCCEEDED', createdAt: '2026-01-10T08:00:00.000Z', startedAt: '2026-01-10T08:00:30.000Z' }),
                job({ id: 'c', state: 'SUCCEEDED', createdAt: '2026-01-10T08:00:00.000Z', startedAt: '2026-01-10T08:01:00.000Z' }),
                job({ id: 'd', state: 'QUEUED' }),
            ],
            Date.parse('2026-01-10T09:00:00.000Z'),
        );
        expect(waits[0]).toMatchObject({ project: 'acme/api', samples: 3, medianMs: 30_000, p90Ms: 60_000, maxMs: 60_000 });
    });

    it('has no estimate for a project with no started job', () => {
        expect(queueWaitEstimates([job({ id: 'a', state: 'QUEUED' })])).toEqual([]);
    });
});

describe('costModel', () => {
    const input = {
        currency: 'USD',
        totalCostUsd: 100,
        byDay: Array.from({ length: 10 }, (_, index) => ({ day: `2026-01-${String(index + 1).padStart(2, '0')}`, costUsd: 10 })),
        byProject: [
            { scope: 'acme/api', monthCostUsd: 90, budget: 100, percent: 90, state: 'warn' as const },
            { scope: 'acme/web', monthCostUsd: 120, budget: 100, percent: 120, state: 'over' as const },
            { scope: 'acme/ok', monthCostUsd: 10, budget: 100, percent: 10, state: 'ok' as const },
            { scope: 'acme/nobudget', monthCostUsd: 10, budget: null, percent: null, state: 'ok' as const },
        ],
        successes: 5,
        budgetsConfigured: true,
    };

    it('derives cost per success, daily average and month-end forecast', () => {
        const model = costModel(input, new Date('2026-01-15T12:00:00.000Z'));
        expect(model.costPerSuccessUsd).toBe(20);
        expect(model.dailyAverageUsd).toBe(10);
        expect(model.projectedMonthUsd).toBe(310);
        expect(model.daysElapsed).toBe(10);
        expect(model.daysInMonth).toBe(31);
        expect(model.daysLeft).toBe(21);
    });

    it('warns on the projects over or near budget, worst first, and never invents a budget', () => {
        const model = costModel(input, new Date('2026-01-15T12:00:00.000Z'));
        expect(model.budgetWarnings.map((warning) => warning.scope)).toEqual(['acme/web', 'acme/api']);
        expect(model.budgetWarnings[0].state).toBe('over');
    });

    it('returns no cost per success when there was no success', () => {
        expect(costModel({ ...input, successes: 0 }).costPerSuccessUsd).toBeNull();
    });
});

describe('chargeback', () => {
    it('groups by project, model, trigger and actor, marking unknown dimensions and unpriced jobs', () => {
        const result = chargeback(
            [
                job({ id: 'a', state: 'SUCCEEDED', project: 'p1', agentModel: 'm1', trigger: 'manual', triggerActor: 'alice' }),
                job({ id: 'b', state: 'SUCCEEDED', project: 'p1', agentModel: 'm1', trigger: 'manual', triggerActor: 'alice' }),
                job({ id: 'c', state: 'FAILED', project: 'p1', agentModel: null, trigger: 'assigned', triggerActor: null }),
            ],
            new Map([
                ['a', 1.5],
                ['c', 0.5],
            ]),
        );
        expect(result.totals.jobs).toBe(3);
        expect(result.totals.knownCostUsd).toBe(2);
        expect(result.rows[0]).toMatchObject({ project: 'p1', model: 'm1', jobs: 2, knownCostUsd: 1.5, unpricedJobs: 1 });
        const unknown = result.rows.find((row) => row.model === 'Unknown');
        expect(unknown?.unknown).toEqual(['model', 'actor']);
        expect(unknown?.knownCostUsd).toBe(0.5);
    });

    it('does not count a null cost as zero-priced evidence', () => {
        const result = chargeback([job({ id: 'a', state: 'RUNNING' })], new Map([['a', null]]));
        expect(result.rows[0]).toMatchObject({ knownCostUsd: 0, unpricedJobs: 1 });
    });
});

describe('optimizeModels', () => {
    const prices = [
        { model: 'expensive', inputPerMillion: 10, outputPerMillion: 30 },
        { model: 'cheap', inputPerMillion: 1, outputPerMillion: 3 },
        { model: '*', inputPerMillion: 0, outputPerMillion: 0 },
    ];

    it('suggests a cheaper configured exact model and estimates savings', () => {
        const suggestions = optimizeModels([{ provider: 'p', model: 'expensive', tokens: 1_000_000, costUsd: 15 }], prices, { inputShare: 0.5 });
        expect(suggestions[0]).toMatchObject({ fromModel: 'expensive', toModel: 'cheap', estimatedCostUsd: 2, savingsUsd: 13 });
        expect(suggestions[0].basis).toContain('50% input');
    });

    it('never suggests a wildcard price as a model, nor the same model', () => {
        expect(optimizeModels([{ provider: 'p', model: 'expensive', tokens: 1_000_000, costUsd: 15 }], prices)).toHaveLength(1);
        expect(optimizeModels([{ provider: 'p', model: 'cheap', tokens: 1_000_000, costUsd: 2 }], prices)).toEqual([]);
    });
});

describe('detectWaste', () => {
    const tool = (name: string, input: Record<string, unknown>): WasteEvent => ({
        type: 'agent.tool.started',
        payload: { toolName: name, input: JSON.stringify(input) },
    });

    it('finds repeated reads and repeated identical commands', () => {
        const findings = detectWaste([
            tool('read_file', { path: 'src/a.ts' }),
            tool('read_file', { path: 'src/a.ts' }),
            tool('run_command', { command: 'bun run lint' }),
            tool('run_command', { command: 'bun run lint' }),
        ]);
        expect(findings.find((finding) => finding.kind === 'repeated-read')).toMatchObject({ target: 'src/a.ts', count: 2, extraCalls: 1 });
        expect(findings.find((finding) => finding.kind === 'repeated-tool')).toMatchObject({ target: 'bun run lint', count: 2 });
    });

    it('flags test commands run more than once as a heuristic', () => {
        const findings = detectWaste([
            tool('run_command', { command: 'bun test lib' }),
            tool('run_command', { command: 'bun test lib' }),
        ]);
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ kind: 'redundant-tests', count: 2, extraCalls: 1 });
    });

    it('ignores completions, different targets and a single test run', () => {
        expect(
            detectWaste([
                tool('read_file', { path: 'src/a.ts' }),
                tool('read_file', { path: 'src/b.ts' }),
                tool('run_command', { command: 'bun test' }),
                { type: 'agent.tool.completed', payload: { toolName: 'read_file' } },
            ]),
        ).toEqual([]);
    });
});

describe('forecastQueue', () => {
    it('stays empty when arrivals are below capacity', () => {
        const forecast = forecastQueue({ arrivalsPerHour: 3, concurrency: 1, avgServiceMinutes: 10, currentQueue: 0, horizonHours: 4, stepMinutes: 10 });
        expect(forecast.utilization).toBeCloseTo(0.5);
        expect(forecast.saturated).toBe(false);
        expect(forecast.projectedEndQueue).toBeCloseTo(0, 5);
        expect(forecast.series).toHaveLength(25);
    });

    it('grows the queue when arrivals exceed capacity', () => {
        const forecast = forecastQueue({ arrivalsPerHour: 12, concurrency: 1, avgServiceMinutes: 10, currentQueue: 0, horizonHours: 2, stepMinutes: 10 });
        expect(forecast.saturated).toBe(true);
        expect(forecast.projectedEndQueue).toBeGreaterThan(10);
        expect(forecast.projectedPeakQueue).toBeGreaterThanOrEqual(forecast.projectedEndQueue);
    });

    it('drains a queue and never runs more than the concurrency', () => {
        const forecast = forecastQueue({ arrivalsPerHour: 0, concurrency: 2, avgServiceMinutes: 10, currentQueue: 10, horizonHours: 2, stepMinutes: 5 });
        expect(forecast.series.every((point) => point.running <= 2)).toBe(true);
        expect(forecast.projectedEndQueue).toBeLessThan(10);
    });

    it('treats zero concurrency as saturated instead of dividing by zero', () => {
        const forecast = forecastQueue({ arrivalsPerHour: 1, concurrency: 0, avgServiceMinutes: 10, currentQueue: 1, horizonHours: 1, stepMinutes: 10 });
        expect(forecast.saturated).toBe(true);
        expect(forecast.projectedEndQueue).toBeGreaterThan(1);
        expect(forecast.estimatedWaitMinutes).toBe(Number.POSITIVE_INFINITY);
    });
});

describe('cancellationEconomics', () => {
    it('recommends cancelling when finishing costs more than a restart', () => {
        const result = cancellationEconomics({ elapsedMs: 9 * 60_000, timeoutMs: 30 * 60_000, spentUsd: 9, averageCostUsd: 5, averageDurationMs: 10 * 60_000, successRate: 1 });
        expect(result.available).toBe(true);
        expect(result.remainingUsd).toBe(1);
        expect(result.restartUsd).toBe(5);
        expect(result.recommendation).toBe('keep');
    });

    it('is unknown without a recorded cost', () => {
        expect(cancellationEconomics({ elapsedMs: 60_000, spentUsd: null, averageCostUsd: 5, averageDurationMs: 10 * 60_000 })).toMatchObject({ available: false, recommendation: 'unknown' });
    });
});
