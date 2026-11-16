import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentBudgetAlerts, agentJobCosts, agentJobEvents, agentJobs, type AgentJobCostRow } from '@/config/drizzle/schema';
import type { CostRow } from './costs.logic';

export type JobCostInput = Omit<typeof agentJobCosts.$inferInsert, 'updatedAt'>;

@Injectable()
export class CostsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /** The newest usage events of a job (they are cumulative: the caller takes the largest). */
    async usageEvents(jobId: string, limit = 50): Promise<Array<{ type: string; payload: Record<string, unknown> | null }>> {
        return await this.db
            .select({ type: agentJobEvents.type, payload: agentJobEvents.payload })
            .from(agentJobEvents)
            .where(and(eq(agentJobEvents.jobId, jobId), eq(agentJobEvents.type, 'agent.usage')))
            .orderBy(desc(agentJobEvents.seq))
            .limit(limit);
    }

    async upsert(values: JobCostInput): Promise<void> {
        const { jobId, ...rest } = values;
        await this.db
            .insert(agentJobCosts)
            .values(values)
            .onConflictDoUpdate({ target: agentJobCosts.jobId, set: { ...rest, updatedAt: new Date() } });
    }

    async find(jobId: string): Promise<AgentJobCostRow | null> {
        if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
        const [row] = await this.db.select().from(agentJobCosts).where(eq(agentJobCosts.jobId, jobId));
        return row ?? null;
    }

    /** Recorded jobs since a moment, with what the dashboard shows about each (optionally one scope). */
    async rowsSince(since: Date, scope?: string): Promise<CostRow[]> {
        const rows = await this.db
            .select({ cost: agentJobCosts, title: agentJobs.issueTitle, number: agentJobs.issueNumber, repository: agentJobs.repositoryFullName, role: agentJobs.role })
            .from(agentJobCosts)
            .leftJoin(agentJobs, eq(agentJobs.id, agentJobCosts.jobId))
            .where(scope ? and(gte(agentJobCosts.updatedAt, since), eq(agentJobCosts.scope, scope)) : gte(agentJobCosts.updatedAt, since));
        return rows.map(({ cost, title, number, repository, role }) => ({
            jobId: cost.jobId,
            scope: cost.scope,
            provider: cost.provider,
            model: cost.model,
            inputTokens: cost.inputTokens,
            outputTokens: cost.outputTokens,
            cachedTokens: cost.cachedTokens,
            costUsd: cost.costUsd === null ? null : Number(cost.costUsd),
            priced: cost.priced,
            calls: cost.calls,
            at: cost.updatedAt,
            title: title || (repository ? `${repository}#${number}` : cost.jobId.slice(0, 8)),
            role: role ?? '',
        }));
    }

    /** True when this call recorded the alert (it had not been announced yet). */
    async claimAlert(scope: string, month: string, level: number): Promise<boolean> {
        const rows = await this.db.insert(agentBudgetAlerts).values({ scope, month, level }).onConflictDoNothing().returning({ id: agentBudgetAlerts.id });
        return rows.length > 0;
    }

    /** The thresholds already announced, newest first (optionally one scope). */
    async alerts(limit: number, scope?: string): Promise<Array<{ id: string; scope: string; month: string; level: number; at: Date }>> {
        return await this.db
            .select({ id: agentBudgetAlerts.id, scope: agentBudgetAlerts.scope, month: agentBudgetAlerts.month, level: agentBudgetAlerts.level, at: agentBudgetAlerts.at })
            .from(agentBudgetAlerts)
            .where(scope ? eq(agentBudgetAlerts.scope, scope) : undefined)
            .orderBy(desc(agentBudgetAlerts.at), desc(agentBudgetAlerts.level))
            .limit(limit);
    }
}
