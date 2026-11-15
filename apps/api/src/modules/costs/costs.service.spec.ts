import { describe, expect, it, vi } from 'vitest';
import { CostsService } from './costs.service';
import type { CostRow } from './costs.logic';

function build(options: { rows?: CostRow[]; budget?: number; action?: 'notify' | 'block'; prices?: string[] } = {}) {
    const alerts = new Set<string>();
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
    };
    const settings = {
        getValue: vi.fn(async (key: string) => {
            if (key === 'budgets.monthlyUsd') return options.budget ?? 0;
            if (key === 'budgets.action') return options.action ?? 'notify';
            if (key === 'costs.prices') return options.prices ?? [];
            return 'USD';
        }),
    };
    const coordination = { createMessage: vi.fn(async () => ({})) };
    const service = new CostsService(repository as never, settings as never, coordination as never, { get: () => '' } as never);
    let now = new Date('2026-11-13T12:00:00Z');
    service.clock = () => now;
    return { service, repository, coordination, setNow: (date: Date) => (now = date) };
}

const spent = (amount: number): CostRow => ({ jobId: 'j', scope: 'github:a/b', provider: 'p', model: 'm', inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: amount, priced: true, calls: 1, at: new Date('2026-11-05T00:00:00Z'), title: 't', role: 'r' });

describe('CostsService.status and alerts', () => {
    it('reports spend, percent and state', async () => {
        const { service } = build({ rows: [spent(85)], budget: 100 });
        expect(await service.status('github:a/b')).toMatchObject({ spent: 85, budget: 100, percent: 85, state: 'warn', action: 'notify' });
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
        expect(month.byProject[0]).toMatchObject({ budget: 20, percent: 50, state: 'ok' });
    });
});
