import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { JobCost, ModelPrice } from '@agent-platform/api-contracts';
import { EnvService } from '@/config/env/env.module';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { AgentJob } from '@/config/drizzle/schema';
import { SettingsService } from '@/modules/settings/settings.service';
import { AgentCoordinationRepository } from '@/modules/agent-jobs/repositories/agent-coordination.repository';
import {
    budgetState,
    buildOverview,
    collectPrices,
    costOf,
    levelsReached,
    lookupPrice,
    money,
    monthKey,
    monthStart,
    periodStart,
    repriceRows,
    usageFromEvents,
    type BudgetStatus,
    type CostRow,
} from './costs.logic';
import { CostsRepository } from './costs.repository';

/** The work scope a job belongs to, as settings and budgets name it. */
export const scopeOfJob = (job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): string => `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;

/** Tokens and cost per job, prices, monthly budgets and the alerts when one is nearly or fully spent. */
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

    private async budgetOf(scope: string): Promise<number | null> {
        const value = Number(await this.settings.getValue('budgets.monthlyUsd', scope));
        return Number.isFinite(value) && value > 0 ? value : null;
    }

    private spentBy(rows: readonly CostRow[]): Map<string, number> {
        const spent = new Map<string, number>();
        for (const row of rows) spent.set(row.scope, (spent.get(row.scope) ?? 0) + (row.costUsd ?? 0));
        return spent;
    }

    /** Spend of the current month against the budget of one scope. */
    async status(scope: string): Promise<BudgetStatus> {
        const now = this.clock();
        const rows = repriceRows(await this.repository.rowsSince(monthStart(now), scope), await this.prices());
        const spent = Math.round((this.spentBy(rows).get(scope) ?? 0) * 1e6) / 1e6;
        const budget = await this.budgetOf(scope);
        const action = (await this.settings.getValue('budgets.action', scope)) === 'block' ? 'block' : 'notify';
        return { scope, spent, budget, ...budgetState(spent, budget), action };
    }

    /** The reason new work for a scope is refused (budget reached with action=block), or null. A failure here never blocks. */
    async blockReason(scope: string): Promise<string | null> {
        try {
            const status = await this.status(scope);
            if (status.action !== 'block' || status.state !== 'over' || status.budget === null) return null;
            return `The monthly budget of $${money(status.budget)} for ${scope} is reached ($${money(status.spent)} spent)`;
        } catch (error) {
            this.logger.warn(`Budget check failed for ${scope}, allowing the job: ${sanitizeError(error)}`);
            return null;
        }
    }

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

    /** Announce the first crossing of 80% and 100% of a scope's budget in a month, once. Never throws. */
    async checkAlerts(scope: string): Promise<void> {
        try {
            const status = await this.status(scope);
            const levels = levelsReached(status.percent);
            if (!levels.length || status.budget === null) return;
            const month = monthKey(this.clock());
            let newest: 80 | 100 | null = null;
            for (const level of levels) if (await this.repository.claimAlert(scope, month, level)) newest = level;
            if (!newest) return;
            const body =
                newest === 100
                    ? `Budget reached: ${scope} has spent $${money(status.spent)} of its $${money(status.budget)} monthly budget.${status.action === 'block' ? ' New jobs are refused until next month.' : ' Jobs keep running (the budget action is notify).'}`
                    : `Budget warning: ${scope} has spent $${money(status.spent)} of its $${money(status.budget)} monthly budget (${Math.round(status.percent ?? 0)}%).`;
            await this.coordination.createMessage({ fromJobId: null, toJobId: null, scope, kind: 'warning', body, source: 'orchestrator' });
            // There is no generic notice type for platform-wide events, so the notifiers are not used; the log keeps a trace.
            this.logger.warn(body);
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
