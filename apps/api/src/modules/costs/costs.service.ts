import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { BudgetAction, BudgetAlert, JobCost, ModelPrice } from '@agent-platform/api-contracts';
import { EnvService } from '@/config/env/env.module';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { AgentJob } from '@/config/drizzle/schema';
import { SettingsService } from '@/modules/settings/settings.service';
import { AgentCoordinationRepository } from '@/modules/agent-jobs/repositories/agent-coordination.repository';
import {
    budgetActionOf,
    budgetState,
    buildAllocation,
    buildOverview,
    collectPrices,
    costOf,
    levelsReached,
    lookupModelLimit,
    lookupPrice,
    money,
    monthKey,
    monthStart,
    numberOrNull,
    parseModelLimits,
    periodStart,
    projectMonth,
    repriceRows,
    resolveBudget,
    usageFromEvents,
    type BudgetStatus,
    type CostRow,
} from './costs.logic';
import { CostsRepository } from './costs.repository';

/** The work scope a job belongs to, as settings and budgets name it. */
export const scopeOfJob = (job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): string => `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;

const BUDGET_KEYS = { monthlyUsd: 'budgets.monthlyUsd', softUsd: 'budgets.softMonthlyUsd', perJobUsd: 'budgets.perJobUsd', action: 'budgets.action', modelLimits: 'budgets.modelLimits' } as const;
const GLOBAL = 'global';
const round = (value: number): number => Math.round(value * 1e6) / 1e6;
const sum = (rows: readonly CostRow[]): number => rows.reduce((total, row) => total + (row.costUsd ?? 0), 0);

export interface BudgetInput {
    scope: string;
    monthlyUsd?: number | null;
    softUsd?: number | null;
    perJobUsd?: number | null;
    action?: BudgetAction | null;
    modelLimits?: string[] | null;
}

/** Tokens and cost per job, prices, monthly budgets, their alerts and enforcement. */
@Injectable()
export class CostsService {
    private readonly logger = new Logger(CostsService.name);
    /** Replaceable in tests. */
    clock: () => Date = () => new Date();

    constructor(
        private readonly repository: CostsRepository,
        private readonly settings: SettingsService,
        private readonly coordination: AgentCoordinationRepository,
        private readonly env: EnvService,
    ) {}

    async currency(): Promise<string> {
        const value = await this.settings.getValue<string>('costs.currency');
        return String(value || 'USD').slice(0, 8);
    }

    /** The prices in force: the Settings list first, then AGENT_MODEL_PRICES. */
    async prices(): Promise<ModelPrice[]> {
        const items = await this.settings.getValue<string[]>('costs.prices').catch(() => [] as string[]);
        const { prices, problems } = collectPrices(Array.isArray(items) ? items : [], this.env.get('AGENT_MODEL_PRICES'));
        if (problems.length) this.logger.warn(`Ignoring part of the model prices: ${problems.join('; ')}`);
        return prices;
    }

    /** Idempotent: records (or overwrites) what the job spent from its usage events. Best-effort: never throws. */
    async recordForJob(job: AgentJob): Promise<JobCost | null> {
        try {
            const usage = usageFromEvents(await this.repository.usageEvents(job.id));
            // Vendor agents report no tokens: nothing is recorded, the dashboard says so instead of showing zero.
            if (!usage) return null;
            const provider = job.agentProvider ?? '';
            const model = job.agentModel ?? '';
            const price = lookupPrice(await this.prices(), provider, model);
            const scope = scopeOfJob(job);
            await this.repository.upsert({
                jobId: job.id,
                scope,
                provider,
                model,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cachedTokens: 0,
                costUsd: price ? costOf(usage.inputTokens, usage.outputTokens, price).toFixed(6) : null,
                priced: Boolean(price),
                calls: usage.calls,
            });
            await this.checkAlerts(scope);
            return await this.forJob(job.id);
        } catch (error) {
            this.logger.warn(`Could not record the cost of job ${job.id}: ${sanitizeError(error)}`);
            return null;
        }
    }

    async forJob(jobId: string): Promise<JobCost | null> {
        const row = await this.repository.find(jobId);
        if (!row) return null;
        return {
            jobId: row.jobId,
            scope: row.scope,
            provider: row.provider,
            model: row.model,
            inputTokens: row.inputTokens,
            outputTokens: row.outputTokens,
            cachedTokens: row.cachedTokens,
            costUsd: row.costUsd === null ? null : Number(row.costUsd),
            priced: row.priced,
            calls: row.calls,
            updatedAt: row.updatedAt.toISOString(),
        };
    }

    // ------------------------------------------------------------------ budgets

    /** The effective budget of a scope, with where each value comes from. */
    async resolve(scope: string) {
        const [monthlyUsd, softUsd, perJobUsd, action, modelLimits] = await Promise.all([
            this.settings.get(BUDGET_KEYS.monthlyUsd, scope),
            this.settings.get(BUDGET_KEYS.softUsd, scope),
            this.settings.get(BUDGET_KEYS.perJobUsd, scope),
            this.settings.get(BUDGET_KEYS.action, scope),
            this.settings.get(BUDGET_KEYS.modelLimits, scope),
        ]);
        return resolveBudget({ monthlyUsd, softUsd, perJobUsd, action, modelLimits });
    }

    private async monthRows(scope?: string): Promise<CostRow[]> {
        const rows = await this.repository.rowsSince(monthStart(this.clock()), scope === GLOBAL ? undefined : scope);
        return repriceRows(rows, await this.prices());
    }

    private async budgetOf(scope: string): Promise<number | null> {
        return numberOrNull(await this.settings.getValue(BUDGET_KEYS.monthlyUsd, scope));
    }

    private spentBy(rows: readonly CostRow[]): Map<string, number> {
        const spent = new Map<string, number>();
        for (const row of rows) spent.set(row.scope, (spent.get(row.scope) ?? 0) + (row.costUsd ?? 0));
        return spent;
    }

    /** Spend of the current month against the budget of one scope. */
    async status(scope: string): Promise<BudgetStatus> {
        const [rows, budget, action, soft] = await Promise.all([
            this.monthRows(scope),
            this.budgetOf(scope),
            this.settings.getValue(BUDGET_KEYS.action, scope),
            this.settings.getValue(BUDGET_KEYS.softUsd, scope),
        ]);
        const spent = round(sum(rows));
        return { scope, spent, budget, softBudget: numberOrNull(soft), ...budgetState(spent, budget), action: budgetActionOf(action) };
    }

    /** The per-job default of a scope, used when a job has no cost limit of its own. */
    async defaultJobLimit(scope: string): Promise<number | null> {
        return numberOrNull(await this.settings.getValue(BUDGET_KEYS.perJobUsd, scope));
    }

    /** Spend of one model in a project this month against its configured model limit. */
    async modelStatus(scope: string, provider: string, model: string): Promise<BudgetStatus & { model: string }> {
        const [items, action] = await Promise.all([this.settings.getValue(BUDGET_KEYS.modelLimits, scope), this.settings.getValue(BUDGET_KEYS.action, scope)]);
        const limit = lookupModelLimit(parseModelLimits(Array.isArray(items) ? items : []).limits, provider, model);
        if (!limit) return { scope, model, spent: 0, budget: null, percent: null, state: 'ok', action: budgetActionOf(action) };
        const rows = (await this.monthRows(scope)).filter((row) => row.model.toLowerCase() === model.trim().toLowerCase());
        const spent = round(sum(rows));
        return { scope, model, spent, budget: limit.usd, ...budgetState(spent, limit.usd), action: budgetActionOf(action) };
    }

    /** One scope's effective budget, its month-to-date spend, projection and thresholds reached. */
    async budgetView(scope: string) {
        const now = this.clock();
        const [rows, resolved, currency] = await Promise.all([this.monthRows(scope), this.resolve(scope), this.currency()]);
        const relevant = scope === GLOBAL ? rows : rows.filter((row) => row.scope === scope);
        const spent = round(sum(relevant));
        const status = budgetState(spent, resolved.monthlyUsd);
        return {
            scope,
            currency,
            monthlyUsd: resolved.monthlyUsd,
            softUsd: resolved.softUsd,
            perJobUsd: resolved.perJobUsd,
            action: resolved.action,
            modelLimits: resolved.modelLimits,
            sources: resolved.sources,
            spentUsd: spent,
            projectedUsd: projectMonth(spent, now).projectedUsd,
            percent: status.percent,
            state: status.state,
            levels: levelsReached(status.percent),
        };
    }

    /** Every scope with spending this month, plus `global`; or just one when asked. */
    async budgets(scope?: string) {
        const currency = await this.currency();
        if (scope) return { currency, views: [await this.budgetView(scope)] };
        const scopes = [...new Set((await this.monthRows()).map((row) => row.scope))].sort((a, b) => a.localeCompare(b));
        return { currency, views: await Promise.all([GLOBAL, ...scopes].map((entry) => this.budgetView(entry))) };
    }

    /** Set (or, with null, reset) the budget fields of a scope. Administrators only at the controller. */
    async setBudget(input: BudgetInput) {
        const scope = input.scope.trim();
        const writes: Array<Promise<unknown>> = [];
        const writeNumber = (key: string, value: number | null | undefined) => {
            if (value === undefined) return;
            if (value === null || value === 0) writes.push(this.settings.reset(key, scope));
            else writes.push(this.settings.set(key, scope, value));
        };
        writeNumber(BUDGET_KEYS.monthlyUsd, input.monthlyUsd);
        writeNumber(BUDGET_KEYS.softUsd, input.softUsd);
        writeNumber(BUDGET_KEYS.perJobUsd, input.perJobUsd);
        if (input.action !== undefined) writes.push(input.action === null ? this.settings.reset(BUDGET_KEYS.action, scope) : this.settings.set(BUDGET_KEYS.action, scope, input.action));
        if (input.modelLimits !== undefined) {
            if (input.modelLimits === null) writes.push(this.settings.reset(BUDGET_KEYS.modelLimits, scope));
            else {
                const { limits, problems } = parseModelLimits(input.modelLimits);
                if (problems.length) throw new BadRequestException(`Model limits: ${problems.join('; ')}`);
                writes.push(this.settings.set(BUDGET_KEYS.modelLimits, scope, limits.map((limit) => `${limit.model}=${limit.usd}`)));
            }
        }
        await Promise.all(writes);
        return await this.budgetView(scope);
    }

    async resetBudget(scope: string) {
        await Promise.all(Object.values(BUDGET_KEYS).map((key) => this.settings.reset(key, scope.trim())));
        return await this.budgetView(scope.trim());
    }

    /** The reason new work for a scope is refused (budget reached with action block/cancel), or null. A failure here never blocks. */
    async blockReason(scope: string): Promise<string | null> {
        try {
            const status = await this.status(scope);
            if (status.action === 'notify' || status.state !== 'over' || status.budget === null) return null;
            return `The monthly budget of $${money(status.budget)} for ${scope} is reached ($${money(status.spent)} spent)`;
        } catch (error) {
            this.logger.warn(`Budget check failed for ${scope}, allowing the job: ${sanitizeError(error)}`);
            return null;
        }
    }

    // ------------------------------------------------------------------ reports

    async overview(period: 'today' | 'week' | 'month' | '30d') {
        const now = this.clock();
        const monthFrom = monthStart(now);
        const since = periodStart(period, now);
        const prices = await this.prices();
        const rows = repriceRows(await this.repository.rowsSince(since < monthFrom ? since : monthFrom), prices);
        const monthSpent = this.spentBy(rows.filter((row) => row.at >= monthFrom));
        const budgets = new Map<string, number | null>();
        for (const scope of new Set(rows.map((row) => row.scope))) budgets.set(scope, await this.budgetOf(scope));
        return buildOverview({ period, now, rows, monthSpent, budgetOf: (scope) => budgets.get(scope) ?? null, currency: await this.currency() });
    }

    async allocation(period: 'today' | 'week' | 'month' | '30d') {
        const now = this.clock();
        const monthFrom = monthStart(now);
        const since = periodStart(period, now);
        const rows = repriceRows(await this.repository.rowsSince(since < monthFrom ? since : monthFrom), await this.prices());
        const budgets = new Map<string, number | null>();
        for (const scope of new Set(rows.map((row) => row.scope))) budgets.set(scope, await this.budgetOf(scope));
        return buildAllocation({ period, now, rows, budgetOf: (scope) => budgets.get(scope) ?? null, currency: await this.currency() });
    }

    /** Thresholds already announced, so the page can show why a project is flagging. */
    async alerts(limit: number, scope?: string): Promise<{ month: string; alerts: BudgetAlert[] }> {
        const rows = await this.repository.alerts(limit, scope);
        return {
            month: monthKey(this.clock()),
            alerts: rows.map((row) => ({
                id: row.id,
                scope: row.scope,
                month: row.month,
                level: row.level,
                kind: row.level >= 100 ? 'exceeded' : 'warning',
                message: `${row.scope} reached ${row.level}% of its monthly budget (${row.month}).`,
                at: row.at.toISOString(),
            })),
        };
    }

    /** Announce the first crossing of 50%, 80% and 100% of a scope's budget in a month, once. Never throws. */
    async checkAlerts(scope: string): Promise<void> {
        try {
            const status = await this.status(scope);
            const levels = levelsReached(status.percent);
            if (!levels.length || status.budget === null) return;
            const month = monthKey(this.clock());
            let newest: 50 | 80 | 100 | null = null;
            for (const level of levels) if (await this.repository.claimAlert(scope, month, level)) newest = level;
            if (!newest) return;
            const body =
                newest === 100
                    ? `Budget reached: ${scope} has spent $${money(status.spent)} of its $${money(status.budget)} monthly budget.${status.action === 'cancel' ? ' Running jobs are being stopped.' : status.action === 'block' ? ' New jobs are paused until next month.' : ' Jobs keep running (the budget action is notify).'}`
                    : newest === 80
                      ? `Budget warning: ${scope} has spent $${money(status.spent)} of its $${money(status.budget)} monthly budget (${Math.round(status.percent ?? 0)}%).`
                      : `Budget notice: ${scope} has reached ${Math.round(status.percent ?? 0)}% of its $${money(status.budget)} monthly budget ($${money(status.spent)} spent).`;
            await this.coordination.createMessage({ fromJobId: null, toJobId: null, scope, kind: 'warning', body, source: 'orchestrator' });
            // There is no generic notice type for platform-wide events, so the notifiers are not used; the log keeps a trace.
            this.logger.warn(`${newest >= 100 ? 'cost.budget_exceeded' : 'cost.budget_alert'} ${body}`);
        } catch (error) {
            this.logger.warn(`Budget alert check failed for ${scope}: ${sanitizeError(error)}`);
        }
    }

    /** Daily: catches a budget lowered below the spend, and months that began over a limit. */
    @Cron('0 7 * * *')
    async tick(): Promise<void> {
        try {
            const rows = await this.repository.rowsSince(monthStart(this.clock()));
            for (const scope of new Set(rows.map((row) => row.scope))) await this.checkAlerts(scope);
        } catch (error) {
            this.logger.warn(`Daily budget check failed: ${sanitizeError(error)}`);
        }
    }
}
