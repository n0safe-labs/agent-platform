import { describe, expect, it } from 'vitest';
import { budgetActionOf, budgetState, buildAllocation, buildOverview, collectPrices, costOf, fillDays, levelsReached, lookupModelLimit, lookupPrice, numberOrNull, parseModelLimits, parsePriceItems, periodStart, projectMonth, repriceRows, resolveBudget, usageFromEvents, type CostRow } from './costs.logic';

describe('price parsing and lookup', () => {
    it('reads model=input:output and reports what it cannot use', () => {
        const { prices, problems } = parsePriceItems(['gpt-4o=2.5:10', 'claude-*=3:15', 'broken', 'x=1', '=1:2', 'ollama/*=0:0']);
        expect(prices.map((p) => p.model)).toEqual(['gpt-4o', 'claude-*', 'ollama/*']);
        expect(problems).toHaveLength(3);
    });

    it('puts settings entries before the AGENT_MODEL_PRICES fallback', () => {
        const { prices } = collectPrices(['gpt-4o=1:2'], '{"gpt-4o":{"in":9,"out":9},"claude-*":{"in":3,"out":15}}');
        expect(lookupPrice(prices, 'openai', 'gpt-4o')?.inputPerMillion).toBe(1);
        expect(lookupPrice(prices, 'x', 'claude-sonnet')?.outputPerMillion).toBe(15);
    });

    it('matches wildcards, provider/* and a catch-all, and is null when nothing matches', () => {
        const prices = parsePriceItems(['claude-opus-*=15:75', 'claude-*=3:15', 'local/*=0:0']).prices;
        expect(lookupPrice(prices, 'anthropic', 'claude-opus-5')?.inputPerMillion).toBe(15);
        expect(lookupPrice(prices, 'anthropic', 'claude-haiku')?.inputPerMillion).toBe(3);
        expect(lookupPrice(prices, 'local', 'llama3')?.inputPerMillion).toBe(0);
        expect(lookupPrice(prices, 'other', 'llama3')).toBeNull();
        expect(lookupPrice([...prices, ...parsePriceItems(['*=1:1']).prices], 'other', 'llama3')?.inputPerMillion).toBe(1);
        expect(lookupPrice(prices, 'other', '')).toBeNull();
    });
});

describe('cost math', () => {
    it('is tokens times the price per million, rounded to six decimals', () => {
        const price = { model: 'm', inputPerMillion: 3, outputPerMillion: 15 };
        expect(costOf(1_000_000, 100_000, price)).toBe(4.5);
        expect(costOf(1234, 567, price)).toBe(0.012207);
        expect(costOf(1, 1, { model: 'm', inputPerMillion: 0.3, outputPerMillion: 0.3333333 })).toBe(0.000001);
        expect(costOf(0, 0, price)).toBe(0);
    });
});

describe('usageFromEvents', () => {
    it('takes the largest cumulative value, never a sum', () => {
        const usage = usageFromEvents([
            { type: 'agent.usage', payload: { promptTokens: 100, completionTokens: 20, totalTokens: 120, requests: 1 } },
            { type: 'agent.usage', payload: { promptTokens: 300, completionTokens: 70, totalTokens: 370, requests: 2 } },
            { type: 'agent.other', payload: { promptTokens: 9999 } },
        ]);
        expect(usage).toEqual({ inputTokens: 300, outputTokens: 70, calls: 2 });
    });

    it('is null when nothing was reported or the tokens are zero', () => {
        expect(usageFromEvents([])).toBeNull();
        expect(usageFromEvents([{ type: 'agent.usage', payload: { promptTokens: 0, completionTokens: 0, requests: 3 } }])).toBeNull();
        expect(usageFromEvents([{ type: 'agent.usage', payload: null }])).toBeNull();
    });
});

describe('budget state', () => {
    it('has no state without a budget', () => {
        expect(budgetState(50, 0)).toEqual({ percent: null, state: 'ok' });
        expect(budgetState(50, null).state).toBe('ok');
    });
    it('warns from 50% and is over from 100%', () => {
        expect(budgetState(49.9, 100).state).toBe('ok');
        expect(budgetState(50, 100).state).toBe('warn');
        expect(budgetState(79.9, 100).state).toBe('warn');
        expect(budgetState(100, 100).state).toBe('over');
        expect(budgetState(150, 100)).toEqual({ percent: 150, state: 'over' });
    });
    it('lists the alert levels reached', () => {
        expect(levelsReached(null)).toEqual([]);
        expect(levelsReached(49)).toEqual([]);
        expect(levelsReached(55)).toEqual([50]);
        expect(levelsReached(85)).toEqual([50, 80]);
        expect(levelsReached(120)).toEqual([50, 80, 100]);
    });
});

describe('budget resolution', () => {
    const setting = (value: unknown, source: 'project' | 'global' = 'project') => ({ value, source });

    it('resolves limits, action and model constraints with provenance', () => {
        const budget = resolveBudget({
            monthlyUsd: setting(100),
            softUsd: setting(70),
            perJobUsd: setting('2.5', 'global'),
            action: setting('cancel'),
            modelLimits: setting(['claude-opus-4=20', 'anthropic/claude-sonnet=90', '*=500']),
        });
        expect(budget).toMatchObject({ monthlyUsd: 100, softUsd: 70, perJobUsd: 2.5, action: 'cancel' });
        expect(budget.modelLimits).toEqual([
            { model: 'claude-opus-4', usd: 20 },
            { model: 'anthropic/claude-sonnet', usd: 90 },
            { model: '*', usd: 500 },
        ]);
        expect(budget.sources).toEqual({ monthlyUsd: 'project', softUsd: 'project', perJobUsd: 'global', action: 'project', modelLimits: 'project' });
    });

    it('reads 0, junk and the legacy block/pause as no limit or the matching action', () => {
        expect(numberOrNull(0)).toBeNull();
        expect(numberOrNull('')).toBeNull();
        expect(numberOrNull('12.5')).toBe(12.5);
        expect(budgetActionOf('pause')).toBe('block');
        expect(budgetActionOf('nonsense')).toBe('notify');
        const { limits, problems } = parseModelLimits(['gpt-4o=10', 'broken', 'x=0', 'y=']);
        expect(limits).toEqual([{ model: 'gpt-4o', usd: 10 }]);
        expect(problems).toHaveLength(3);
    });

    it('picks the most specific model limit', () => {
        const limits = [{ model: 'claude-*', usd: 50 }, { model: 'anthropic/claude-sonnet', usd: 20 }, { model: 'claude-opus-4', usd: 10 }, { model: '*', usd: 500 }];
        expect(lookupModelLimit(limits, 'anthropic', 'claude-opus-4')?.usd).toBe(10);
        expect(lookupModelLimit(limits, 'anthropic', 'claude-sonnet')?.usd).toBe(20);
        expect(lookupModelLimit(limits, 'anthropic', 'claude-haiku')?.usd).toBe(50);
        expect(lookupModelLimit(limits, 'other', 'gpt-4o')?.usd).toBe(500);
        expect(lookupModelLimit([{ model: 'gpt-4o', usd: 1 }], 'openai', 'claude')).toBeNull();
    });
});

describe('projection', () => {
    const projectedAt = new Date('2026-11-13T12:00:00Z');
    it('projects month-to-date spend over the whole UTC month', () => {
        expect(projectMonth(26, projectedAt)).toEqual({ projectedUsd: 60, daysElapsed: 13, daysInMonth: 30 });
        expect(projectMonth(0, projectedAt).projectedUsd).toBe(0);
        expect(projectMonth(31, new Date('2026-02-28T23:00:00Z'))).toEqual({ projectedUsd: 31, daysElapsed: 28, daysInMonth: 28 });
    });
});

const now = new Date('2026-11-13T12:00:00Z');
const row = (patch: Partial<CostRow>): CostRow => ({ jobId: 'j', scope: 'github:a/b', provider: 'p', model: 'm', inputTokens: 100, outputTokens: 50, cachedTokens: 0, costUsd: 1, priced: true, calls: 1, at: new Date('2026-11-13T08:00:00Z'), title: 't', role: 'issue_solver', ...patch });

describe('periods and days', () => {
    it('starts at UTC midnight, seven days back, the month start or thirty days back', () => {
        expect(periodStart('today', now).toISOString()).toBe('2026-11-13T00:00:00.000Z');
        expect(periodStart('week', now).toISOString()).toBe('2026-11-07T00:00:00.000Z');
        expect(periodStart('month', now).toISOString()).toBe('2026-11-01T00:00:00.000Z');
        expect(periodStart('30d', now).toISOString()).toBe('2026-10-15T00:00:00.000Z');
    });
    it('zero-fills days without spend', () => {
        const days = fillDays([row({ at: new Date('2026-11-11T10:00:00Z'), costUsd: 2 })], periodStart('week', now), now);
        expect(days).toHaveLength(7);
        expect(days.find((d) => d.day === '2026-11-11')).toEqual({ day: '2026-11-11', costUsd: 2, tokens: 150 });
        expect(days.filter((d) => d.costUsd === 0)).toHaveLength(6);
    });
});

describe('overview aggregation', () => {
    const rows = [
        row({ jobId: 'a', costUsd: 2 }),
        row({ jobId: 'b', scope: 'jira:KEY', provider: 'q', model: 'unknown', costUsd: null, priced: false, inputTokens: 1000, outputTokens: 0 }),
        row({ jobId: 'old', at: new Date('2026-10-01T00:00:00Z'), costUsd: 50 }),
    ];
    const overview = buildOverview({ period: 'month', now, rows, monthSpent: new Map([['github:a/b', 2]]), budgetOf: (scope) => (scope === 'github:a/b' ? 2.5 : null), currency: 'USD' });

    it('totals only the period and counts priced and unpriced jobs', () => {
        expect(overview.totals).toEqual({ costUsd: 2, inputTokens: 1100, outputTokens: 50, jobs: 2, pricedJobs: 1, unpricedJobs: 1 });
        expect(overview.byDay).toHaveLength(13);
    });
    it('shows budget progress per project and the models that lack a price', () => {
        expect(overview.byProject[0]).toMatchObject({ scope: 'github:a/b', budget: 2.5, percent: 80, state: 'warn' });
        expect(overview.byProject[1]).toMatchObject({ scope: 'jira:KEY', budget: null, percent: null, state: 'ok' });
        expect(overview.missingPrices).toEqual([{ provider: 'q', model: 'unknown', tokens: 1000 }]);
        expect(overview.byModel.find((m) => m.model === 'unknown')?.priced).toBe(false);
        expect(overview.budgetsConfigured).toBe(true);
        expect(overview.topJobs[0]?.id).toBe('a');
    });
    it('prices unpriced rows once a price exists', () => {
        const fixed = repriceRows(rows, [{ model: 'unknown', inputPerMillion: 1000, outputPerMillion: 0 }]);
        expect(fixed[1]).toMatchObject({ priced: true, costUsd: 1 });
    });
    it('shows the current month breakdown and projection', () => {
        expect(overview.month).toMatchObject({ spentUsd: 2, projectedUsd: 4.615385, daysElapsed: 13, daysInMonth: 30 });
        expect(overview.month.byHarness.find((entry) => entry.harness === 'p')?.costUsd).toBe(2);
        expect(overview.byHarness.find((entry) => entry.harness === 'q')?.jobs).toBe(1);
    });
});

describe('allocation report', () => {
    const report = buildAllocation({
        period: 'month',
        now,
        rows: [
            row({ jobId: 'a', provider: 'copilot', model: 'gpt-4o', costUsd: 2 }),
            row({ jobId: 'b', provider: 'copilot', model: 'gpt-4o', costUsd: 3 }),
            row({ jobId: 'c', scope: 'jira:KEY', provider: 'claude-code', model: 'sonnet', costUsd: 1 }),
            row({ jobId: 'd', scope: 'jira:KEY', provider: 'claude-code', model: 'unknown', costUsd: null, priced: false, inputTokens: 0, outputTokens: 0 }),
        ],
        budgetOf: (scope) => (scope === 'github:a/b' ? 10 : null),
        currency: 'USD',
    });

    it('groups project, harness and model with totals', () => {
        expect(report.rows).toHaveLength(3);
        expect(report.rows[0]).toMatchObject({ scope: 'github:a/b', harness: 'copilot', model: 'gpt-4o', jobs: 2, costUsd: 5, budgetUsd: 10, percent: 50, state: 'warn' });
        expect(report.rows.find((entry) => entry.model === 'unknown')).toMatchObject({ costUsd: null, priced: false, budgetUsd: null, state: 'ok' });
        expect(report.totals).toEqual({ costUsd: 6, tokens: 450, jobs: 4, unpricedJobs: 1 });
    });
});

