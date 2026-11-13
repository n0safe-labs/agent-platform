import { Injectable } from '@nestjs/common';
import { eq, gte, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentExtensionCalls, agentExtensionSettings, agentFeatureUsage, agentJobs } from '@/config/drizzle/schema';
import type { AgentExtensionSettingsRow } from '@/config/drizzle/schema';
import { dayBefore, dayOf, type UsageRow } from './usage-aggregate';

export interface CallStats {
    pluginId: string;
    calls: number;
    errors: number;
    lastCallAt: Date | null;
}

@Injectable()
export class ExtensionsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /** The few job fields extensions and the platform MCP endpoint need (null when the job does not exist). */
    async findJob(id: string): Promise<{ id: string; state: string; role: string; sourcePlugin: string; sourceScope: string | null; repositoryFullName: string } | null> {
        const [row] = await this.db
            .select({ id: agentJobs.id, state: agentJobs.state, role: agentJobs.role, sourcePlugin: agentJobs.sourcePlugin, sourceScope: agentJobs.sourceScope, repositoryFullName: agentJobs.repositoryFullName })
            .from(agentJobs)
            .where(eq(agentJobs.id, id))
            .limit(1);
        return row ?? null;
    }

    async listSettings(): Promise<AgentExtensionSettingsRow[]> {
        return await this.db.select().from(agentExtensionSettings);
    }

    async findSettings(pluginId: string): Promise<AgentExtensionSettingsRow | null> {
        const [row] = await this.db.select().from(agentExtensionSettings).where(eq(agentExtensionSettings.pluginId, pluginId)).limit(1);
        return row ?? null;
    }

    async upsertSettings(
        pluginId: string,
        values: Partial<Pick<AgentExtensionSettingsRow, 'granted' | 'roles' | 'projects' | 'allProjects' | 'disabledTools'>>,
        updatedBy: string | null,
    ): Promise<AgentExtensionSettingsRow> {
        const [row] = await this.db
            .insert(agentExtensionSettings)
            .values({ pluginId, ...values, updatedBy })
            .onConflictDoUpdate({ target: agentExtensionSettings.pluginId, set: { ...values, updatedBy, updatedAt: new Date() } })
            .returning();
        return row;
    }

    async recordCall(call: { pluginId: string; tool: string; jobId: string | null; ok: boolean; ms: number; error: string | null }): Promise<void> {
        await this.db.insert(agentExtensionCalls).values(call);
    }

    async callStats(since: Date): Promise<CallStats[]> {
        const rows = await this.db
            .select({
                pluginId: agentExtensionCalls.pluginId,
                calls: sql<number>`count(*)::int`,
                errors: sql<number>`(count(*) filter (where ${agentExtensionCalls.ok} = false))::int`,
                lastCallAt: sql<Date | null>`max(${agentExtensionCalls.at})`,
            })
            .from(agentExtensionCalls)
            .where(gte(agentExtensionCalls.at, since))
            .groupBy(agentExtensionCalls.pluginId);
        return rows.map((row) => ({ pluginId: row.pluginId, calls: Number(row.calls), errors: Number(row.errors), lastCallAt: row.lastCallAt ? new Date(row.lastCallAt) : null }));
    }

    /** Count one use of a feature today (upsert-increment on day/feature/project/job). */
    async bumpUsage(input: { feature: string; project: string; jobId: string | null; now?: Date }): Promise<void> {
        const day = dayOf(input.now ?? new Date());
        const jobKey = input.jobId ?? '';
        await this.db
            .insert(agentFeatureUsage)
            .values({ day, feature: input.feature, project: input.project, jobId: input.jobId, jobKey, count: 1 })
            .onConflictDoUpdate({
                target: [agentFeatureUsage.day, agentFeatureUsage.feature, agentFeatureUsage.project, agentFeatureUsage.jobKey],
                set: { count: sql`${agentFeatureUsage.count} + 1` },
            });
    }

    /** Usage rows of the last 30 days, merged per day, feature and job. */
    async usageRows(now: Date = new Date()): Promise<UsageRow[]> {
        const from = dayBefore(now, 29);
        const rows = await this.db
            .select({
                day: agentFeatureUsage.day,
                feature: agentFeatureUsage.feature,
                jobKey: agentFeatureUsage.jobKey,
                count: sql<number>`sum(${agentFeatureUsage.count})::int`,
            })
            .from(agentFeatureUsage)
            .where(gte(agentFeatureUsage.day, from))
            .groupBy(agentFeatureUsage.day, agentFeatureUsage.feature, agentFeatureUsage.jobKey);
        return rows.map((row) => ({ day: String(row.day), feature: row.feature, jobKey: row.jobKey, count: Number(row.count) }));
    }
}
