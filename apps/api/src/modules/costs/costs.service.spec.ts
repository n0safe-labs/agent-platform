import { describe, expect, it, vi } from 'vitest';
import { CostsService } from './costs.service';
import type { CostRow } from './costs.logic';

function build(options: { rows?: CostRow[]; budget?: number; soft?: number; perJob?: number; action?: 'notify' | 'block' | 'cancel'; prices?: string[]; modelLimits?: string[] } = {}) {
    const alerts = new Set<string>();
    const values: Record<string, unknown> = {
        'budgets.monthlyUsd': options.budget ?? 0,
        'budgets.softMonthlyUsd': options.soft ?? 0,
        'budgets.perJobUsd': options.perJob ?? 0,
        'budgets.action': options.action ?? 'notify',
        'budgets.modelLimits': options.modelLimits ?? [],
        'costs.prices': options.prices ?? [],
        'costs.currency': 'USD',
    };
    const repository = {
        usageEvents: vi.fn(async () => [{ type: 'agent.usage', payload: { promptTokens: 1_000_000, completionTokens: 0, requests: 1 } }]),
        upsert: vi.fn(async () => undefined),
        find: vi.fn(async () => null),
        rowsSince: vi.fn(async (since: Date) => (options.rows ?? []).filter((row) => row.at >= since)),
        claimAlert: vi.fn(async (scope: string, month: string, level: number) => {
            const key = `${scope}|${month}|${level}`;
            if (alerts.has(key)) return false;
            alerts.add(key);
            return true;
        }),
        alerts: vi.fn(async (limit: number): Promise<Array<{ id: string; scope: string; month: string; level: number; at: Date }>> => []),
    };
    const settings = {
        get: vi.fn(async (key: string) => ({ value: values[key], source: 'global' })),
        getValue: vi.fn(async (key: string) => values[key]),
        set: vi.fn(async (key: string, scope: string, value: unknown) => {
            values[key] = value;
            return { key, scope, value };
        }),
        reset: vi.fn(async (key: string) => {
            values[key] = 0;
            return { key };
        }),
    };
    const coordination = { createMessage: vi.fn(async () => ({})) };
    const service = new CostsService(repository as never, settings as never, coordination as never, { get: () => '' } as never);
    let now = new Date('2026-11-13T12:00:00Z');
    service.clock = () => now;
    return { service, repository, settings, coordination, setNow: (date: Date) => (now = date) };
}

const spent = (amount: number): CostRow => ({ jobId: 'j', scope: 'github:a/b', provider: 'p', model: 'm', inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: amount, priced: true, calls: 1, at: new Date('2026-11-05T00:00:00Z'), title: 't', role: 'r' });

describe('CostsService.status and alerts', () => {
    it('reports spend, percent and state', async () => {
        const { service } = build({ rows: [spent(85)], budget: 100 });
        expect(await service.status('github:a/b')).toMatchObject({ spent: 85, budget: 100, percent: 85, state: 'warn', action: 'notify' });
    });

    it('exposes the soft budget and the cancel action', async () => {
        const { service } = build({ rows: [spent(55)], budget: 100, soft: 60, action: 'cancel' });
        expect(await service.status('github:a/b')).toMatchObject({ spent: 55, budget: 100, softBudget: 60, percent: 55, state: 'warn', action: 'cancel' });
    });

    it('announces 50%, 80% and 100% once each per month', async () => {
        const { service, coordination } = build({ rows: [spent(55)], budget: 100 });
        await service.checkAlerts('github:a/b');
        await service.checkAlerts('github:a/b');
        expect(coordination.createMessage).toHaveBeenCalledTimes(1);
        expect(coordination.createMessage).toHaveBeenCalledWith(expect.objectContaining({ source: 'orchestrator', scope: 'github:a/b', toJobId: null }));
    });

    it('announces 80% once per month and 100% once, then stays quiet', async () => {
        const { service, coordination, setNow } = build({ rows: [spent(85)], budget: 100 });
        await service.checkAlerts('github:a/b');
        await service.checkAlerts('github:a/b');
        expect(coordination.createMessage).toHaveBeenCalledTimes(1);
        expect(coordination.createMessage).toHaveBeenCalledWith(expect.objectContaining({ source: 'orchestrator', scope: 'github:a/b', toJobId: null }));
        const over = build({ rows: [spent(120)], budget: 100 });
        await over.service.checkAlerts('github:a/b');
        await over.service.checkAlerts('github:a/b');
        expect(over.coordination.createMessage).toHaveBeenCalledTimes(1);
        // A new month starts a new announcement.
        setNow(new Date('2026-12-02T00:00:00Z'));
        await service.checkAlerts('github:a/b');
        expect(coordination.createMessage).toHaveBeenCalledTimes(1);
        const next = build({ rows: [{ ...spent(85), at: new Date('2026-12-01T01:00:00Z') }], budget: 100 });
        next.setNow(new Date('2026-12-02T00:00:00Z'));
        await next.service.checkAlerts('github:a/b');
        expect(next.coordination.createMessage).toHaveBeenCalledTimes(1);
    });

    it('says nothing without a budget', async () => {
        const { service, coordination } = build({ rows: [spent(500)], budget: 0 });
        await service.checkAlerts('github:a/b');
        expect(coordination.createMessage).not.toHaveBeenCalled();
    });

    it('records a job with a price, and without one marks it unpriced', async () => {
        const priced = build({ prices: ['m=3:15'] });
        await priced.service.recordForJob({ id: 'x', sourcePlugin: 'github', sourceScope: null, repositoryFullName: 'a/b', agentProvider: 'p', agentModel: 'm' } as never);
        expect(priced.repository.upsert).toHaveBeenCalledWith(expect.objectContaining({ scope: 'github:a/b', costUsd: '3.000000', priced: true, inputTokens: 1_000_000 }));
        const unpriced = build();
        await unpriced.service.recordForJob({ id: 'x', sourcePlugin: 'jira', sourceScope: 'KEY', repositoryFullName: 'a/b', agentProvider: 'p', agentModel: 'nope' } as never);
        expect(unpriced.repository.upsert).toHaveBeenCalledWith(expect.objectContaining({ scope: 'jira:KEY', costUsd: null, priced: false }));
    });

    it('records nothing when no usage was reported, and never throws', async () => {
        const quiet = build();
        quiet.repository.usageEvents.mockResolvedValueOnce([]);
        expect(await quiet.service.recordForJob({ id: 'x' } as never)).toBeNull();
        expect(quiet.repository.upsert).not.toHaveBeenCalled();
        const broken = build();
        broken.repository.usageEvents.mockRejectedValueOnce(new Error('db down'));
        await expect(broken.service.recordForJob({ id: 'x' } as never)).resolves.toBeNull();
    });
});

describe('CostsService.blockReason (the policy gate)', () => {
    it('refuses only when the action is block and the budget is spent', async () => {
        const blocked = await build({ rows: [spent(100)], budget: 100, action: 'block' }).service.blockReason('github:a/b');
        expect(blocked).toBe('The monthly budget of $100 for github:a/b is reached ($100 spent)');
        expect(await build({ rows: [spent(100)], budget: 100, action: 'notify' }).service.blockReason('github:a/b')).toBeNull();
        expect(await build({ rows: [spent(90)], budget: 100, action: 'block' }).service.blockReason('github:a/b')).toBeNull();
        expect(await build({ rows: [spent(900)], budget: 0, action: 'block' }).service.blockReason('github:a/b')).toBeNull();
    });

    it('allows the job when the costs lookup fails', async () => {
        const failing = build({ budget: 100, action: 'block' });
        failing.repository.rowsSince.mockRejectedValue(new Error('db down'));
        expect(await failing.service.blockReason('github:a/b')).toBeNull();
    });
});

describe('CostsService.overview', () => {
    it('fills the period and shows month budgets', async () => {
        const { service } = build({ rows: [spent(10)], budget: 20 });
        const overview = await service.overview('week');
        expect(overview.byDay).toHaveLength(7);
        expect(overview.totals.jobs).toBe(0);
        const month = await service.overview('month');
        expect(month.totals.costUsd).toBe(10);
        expect(month.byProject[0]).toMatchObject({ budget: 20, percent: 50, state: 'warn' });
        expect(month.month).toMatchObject({ spentUsd: 10, projectedUsd: 23.076923, daysElapsed: 13, daysInMonth: 30 });
    });
});

describe('CostsService budgets', () => {
    it('resolves the effective limits and model constraints with provenance', async () => {
        const { service } = build({ rows: [spent(30)], budget: 100, soft: 60, perJob: 5, action: 'cancel', modelLimits: ['m=10'] });
        const view = await service.budgetView('github:a/b');
        expect(view).toMatchObject({ scope: 'github:a/b', monthlyUsd: 100, softUsd: 60, perJobUsd: 5, action: 'cancel', spentUsd: 30, percent: 30, state: 'ok', levels: [] });
        expect(view.modelLimits).toEqual([{ model: 'm', usd: 10 }]);
        expect(view.sources.monthlyUsd).toBe('global');
        expect(view.projectedUsd).toBe(69.230769);
    });

    it('sets and resets limits through the settings store', async () => {
        const { service, settings } = build();
        const view = await service.setBudget({ scope: 'github:a/b', monthlyUsd: 100, softUsd: 60, perJobUsd: 5, action: 'cancel', modelLimits: ['m=10'] });
        expect(settings.set).toHaveBeenCalledWith('budgets.monthlyUsd', 'github:a/b', 100);
        expect(settings.set).toHaveBeenCalledWith('budgets.action', 'github:a/b', 'cancel');
        expect(settings.set).toHaveBeenCalledWith('budgets.modelLimits', 'github:a/b', ['m=10']);
        expect(view).toMatchObject({ monthlyUsd: 100, softUsd: 60, perJobUsd: 5, action: 'cancel', modelLimits: [{ model: 'm', usd: 10 }] });
        await service.setBudget({ scope: 'github:a/b', monthlyUsd: null });
        expect(settings.reset).toHaveBeenCalledWith('budgets.monthlyUsd', 'github:a/b');
        await service.resetBudget('github:a/b');
        expect(settings.reset).toHaveBeenCalledWith('budgets.perJobUsd', 'github:a/b');
        expect(settings.reset).toHaveBeenCalledWith('budgets.modelLimits', 'github:a/b');
    });

    it('rejects an unusable model limit', async () => {
        const { service } = build();
        await expect(service.setBudget({ scope: 'github:a/b', modelLimits: ['nope'] })).rejects.toThrow(/Model limits/);
    });

    it('reports one model against its monthly limit', async () => {
        const { service } = build({ rows: [spent(10)], modelLimits: ['m=5'] });
        expect(await service.modelStatus('github:a/b', 'p', 'm')).toMatchObject({ model: 'm', spent: 10, budget: 5, percent: 200, state: 'over' });
        expect(await service.modelStatus('github:a/b', 'p', 'other')).toMatchObject({ budget: null, state: 'ok' });
    });

    it('maps recorded thresholds to alerts', async () => {
        const { service, repository } = build();
        repository.alerts.mockResolvedValueOnce([{ id: 'a', scope: 'github:a/b', month: '2026-11', level: 100, at: new Date('2026-11-10T00:00:00Z') }]);
        const result = await service.alerts(10);
        expect(result.alerts[0]).toMatchObject({ scope: 'github:a/b', level: 100, kind: 'exceeded' });
    });
});
