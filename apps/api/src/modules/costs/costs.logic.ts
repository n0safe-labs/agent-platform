import { estimateCost, parseModelPrices, priceFor, type BudgetState, type CostPeriod, type CostsOverview, type ModelPrice } from '@agent-platform/api-contracts';

/** Pure functions behind the costs service: prices, cost math, budget thresholds, periods and the overview. */

export const WARN_PERCENT = 80;
export const OVER_PERCENT = 100;
const DAY_MS = 24 * 3600 * 1000;

// ------------------------------------------------------------------------------------------------ prices

/** `model=input:output` items (USD per 1M tokens) as price entries; what cannot be used is reported, never thrown. */
export function parsePriceItems(items: readonly string[] | null | undefined): { prices: ModelPrice[]; problems: string[] } {
    const prices: ModelPrice[] = [];
    const problems: string[] = [];
    for (const raw of items ?? []) {
        const item = String(raw).trim();
        if (!item) continue;
        const match = /^([^=\s]+)=(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(item);
        if (!match) {
            problems.push(`“${item.slice(0, 60)}” is not model=input:output`);
            continue;
        }
        const input = Number(match[2]);
        const output = Number(match[3]);
        if (!Number.isFinite(input) || !Number.isFinite(output)) {
            problems.push(`“${item.slice(0, 60)}” has a number that is too large`);
            continue;
        }
        prices.push({ model: match[1]!, inputPerMillion: input, outputPerMillion: output });
    }
    return { prices, problems };
}

/** The settings entries first (they win), then the AGENT_MODEL_PRICES JSON as the fallback. */
export function collectPrices(items: readonly string[] | null | undefined, envJson: string | null | undefined): { prices: ModelPrice[]; problems: string[] } {
    const fromSettings = parsePriceItems(items);
    const fromEnv = parseModelPrices(envJson);
    return { prices: [...fromSettings.prices, ...fromEnv.prices], problems: [...fromSettings.problems, ...fromEnv.problems] };
}

/**
 * The price of a model: the most specific match for the model id, then for `provider/model` (so `provider/*` works),
 * then a catch-all `*`. Null = unknown.
 */
export function lookupPrice(prices: readonly ModelPrice[], provider: string | null | undefined, model: string | null | undefined): ModelPrice | null {
    const specific = prices.filter((price) => price.model !== '*');
    const id = (model ?? '').trim();
    if (id) {
        const byModel = priceFor(specific, id);
        if (byModel) return byModel;
        if (provider) {
            const byProvider = priceFor(specific, `${provider}/${id}`);
            if (byProvider) return byProvider;
        }
    }
    return prices.find((price) => price.model === '*') ?? null;
}

/** Cost in USD, rounded to the six decimals the table keeps. */
export function costOf(inputTokens: number, outputTokens: number, price: ModelPrice): number {
    return Math.round(estimateCost({ promptTokens: inputTokens, completionTokens: outputTokens }, price) * 1e6) / 1e6;
}

// ------------------------------------------------------------------------------------------------ usage

export interface JobUsage {
    inputTokens: number;
    outputTokens: number;
    calls: number;
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);

/**
 * Usage events are cumulative for the session, so the answer is the largest value seen (never a sum). Null when no event carried
 * tokens: the host does not report usage, which is different from zero.
 */
export function usageFromEvents(events: ReadonlyArray<{ type: string; payload: Record<string, unknown> | null }>): JobUsage | null {
    let input = 0;
    let output = 0;
    let calls = 0;
    for (const event of events) {
        if (event.type !== 'agent.usage' && event.type !== 'usage') continue;
        const payload = event.payload ?? {};
        input = Math.max(input, count(payload.promptTokens));
        const completion = count(payload.completionTokens);
        const total = count(payload.totalTokens);
        output = Math.max(output, completion, payload.completionTokens === undefined && total > 0 ? Math.max(0, total - count(payload.promptTokens)) : 0);
        calls = Math.max(calls, count(payload.requests));
    }
    if (input === 0 && output === 0) return null;
    return { inputTokens: input, outputTokens: output, calls };
}

// ------------------------------------------------------------------------------------------------ budgets

export interface BudgetStatus {
    scope: string;
    spent: number;
    /** Null when no budget is set (0 = no limit). */
    budget: number | null;
    percent: number | null;
    state: BudgetState;
    action: 'notify' | 'block';
}

export function budgetState(spent: number, budget: number | null | undefined): { percent: number | null; state: BudgetState } {
    if (!budget || budget <= 0) return { percent: null, state: 'ok' };
    const percent = (spent / budget) * 100;
    return { percent: Math.round(percent * 10) / 10, state: percent >= OVER_PERCENT ? 'over' : percent >= WARN_PERCENT ? 'warn' : 'ok' };
}

/** The alert levels (80, 100) a percentage has reached. */
export function levelsReached(percent: number | null): Array<80 | 100> {
    if (percent === null) return [];
    return ([80, 100] as const).filter((level) => percent >= level);
}

export const monthKey = (date: Date): string => date.toISOString().slice(0, 7);
export const monthStart = (date: Date): Date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
const dayStart = (date: Date): Date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
export const money = (value: number): string => (value < 10 ? value.toFixed(2) : value.toFixed(0));

// ------------------------------------------------------------------------------------------------ overview

export interface CostRow {
    jobId: string;
    scope: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    costUsd: number | null;
    priced: boolean;
    calls: number;
    at: Date;
    title: string;
    role: string;
}

/** Rows that had no price when recorded, priced with today's prices (a person may have added one since). */
export function repriceRows(rows: readonly CostRow[], prices: readonly ModelPrice[]): CostRow[] {
    return rows.map((row) => {
        if (row.priced && row.costUsd !== null) return row;
        const price = lookupPrice(prices, row.provider, row.model);
        return price ? { ...row, costUsd: costOf(row.inputTokens, row.outputTokens, price), priced: true } : { ...row, costUsd: null, priced: false };
    });
}

export function periodStart(period: CostPeriod, now: Date): Date {
    const today = dayStart(now);
    switch (period) {
        case 'today':
            return today;
        case 'week':
            return new Date(today.getTime() - 6 * DAY_MS);
        case '30d':
            return new Date(today.getTime() - 29 * DAY_MS);
        case 'month':
            return monthStart(now);
    }
}

/** One entry per UTC day from `since` to today, zeros where nothing was spent. */
export function fillDays(rows: ReadonlyArray<{ at: Date; costUsd: number | null; inputTokens: number; outputTokens: number }>, since: Date, now: Date): Array<{ day: string; costUsd: number; tokens: number }> {
    const days = new Map<string, { costUsd: number; tokens: number }>();
    for (let t = dayStart(since).getTime(); t <= dayStart(now).getTime(); t += DAY_MS) days.set(new Date(t).toISOString().slice(0, 10), { costUsd: 0, tokens: 0 });
    for (const row of rows) {
        const entry = days.get(row.at.toISOString().slice(0, 10));
        if (!entry) continue;
        entry.costUsd += row.costUsd ?? 0;
        entry.tokens += row.inputTokens + row.outputTokens;
    }
    return [...days.entries()].map(([day, value]) => ({ day, costUsd: round(value.costUsd), tokens: value.tokens }));
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;

export interface OverviewInput {
    period: CostPeriod;
    now: Date;
    /** Rows of the period (already re-priced). */
    rows: readonly CostRow[];
    /** Spend of the current month by scope, for the budget bars. */
    monthSpent: ReadonlyMap<string, number>;
    budgetOf: (scope: string) => number | null;
    currency: string;
}

export function buildOverview(input: OverviewInput): CostsOverview {
    const since = periodStart(input.period, input.now);
    const rows = input.rows.filter((row) => row.at >= since);
    const totals = { costUsd: 0, inputTokens: 0, outputTokens: 0, jobs: rows.length, pricedJobs: 0, unpricedJobs: 0 };
    const projects = new Map<string, { costUsd: number; jobs: number }>();
    const models = new Map<string, { provider: string; model: string; costUsd: number; tokens: number; jobs: number; priced: boolean }>();
    const missing = new Map<string, { provider: string; model: string; tokens: number }>();
    for (const row of rows) {
        const cost = row.costUsd ?? 0;
        totals.costUsd += cost;
        totals.inputTokens += row.inputTokens;
        totals.outputTokens += row.outputTokens;
        if (row.priced) totals.pricedJobs += 1;
        else totals.unpricedJobs += 1;
        const project = projects.get(row.scope) ?? { costUsd: 0, jobs: 0 };
        project.costUsd += cost;
        project.jobs += 1;
        projects.set(row.scope, project);
        const key = `${row.provider}\u0000${row.model}`;
        const model = models.get(key) ?? { provider: row.provider, model: row.model, costUsd: 0, tokens: 0, jobs: 0, priced: true };
        model.costUsd += cost;
        model.tokens += row.inputTokens + row.outputTokens;
        model.jobs += 1;
        if (!row.priced) {
            model.priced = false;
            const gap = missing.get(key) ?? { provider: row.provider, model: row.model, tokens: 0 };
            gap.tokens += row.inputTokens + row.outputTokens;
            missing.set(key, gap);
        }
        models.set(key, model);
    }
    const byProject = [...projects.entries()]
        .map(([scope, value]) => {
            const budget = input.budgetOf(scope);
            const status = budgetState(input.monthSpent.get(scope) ?? 0, budget);
            return { scope, costUsd: round(value.costUsd), jobs: value.jobs, monthCostUsd: round(input.monthSpent.get(scope) ?? 0), budget: budget && budget > 0 ? budget : null, percent: status.percent, state: status.state };
        })
        .sort((a, b) => b.costUsd - a.costUsd || a.scope.localeCompare(b.scope));
    return {
        period: input.period,
        since: since.toISOString(),
        currency: input.currency,
        totals: { ...totals, costUsd: round(totals.costUsd) },
        byDay: fillDays(rows, since, input.now),
        byProject,
        byModel: [...models.values()].map((m) => ({ ...m, costUsd: round(m.costUsd) })).sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens),
        topJobs: [...rows]
            .sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens))
            .slice(0, 10)
            .map((row) => ({ id: row.jobId, title: row.title, role: row.role, costUsd: round(row.costUsd ?? 0), tokens: row.inputTokens + row.outputTokens })),
        missingPrices: [...missing.values()].sort((a, b) => b.tokens - a.tokens),
        budgetsConfigured: byProject.some((p) => p.budget !== null) || [...input.monthSpent.keys()].some((scope) => (input.budgetOf(scope) ?? 0) > 0),
    };
}
