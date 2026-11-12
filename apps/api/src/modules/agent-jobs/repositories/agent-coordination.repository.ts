import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import {
    agentClaims,
    agentMessages,
    agentOrchestratorLog,
    agentOrchestratorSettings,
    type AgentClaimRow,
    type AgentMessageRow,
    type AgentOrchestratorLogRow,
} from '@/config/drizzle/schema';

export type MessageInput = Omit<typeof agentMessages.$inferInsert, 'id' | 'createdAt'>;
export type LogInput = Omit<typeof agentOrchestratorLog.$inferInsert, 'id' | 'at'>;

/** Claims, messages, the orchestrator's log and its single settings row. */
@Injectable()
export class AgentCoordinationRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    // ---------------------------------------------------------------- claims
    async upsertClaim(values: { jobId: string; codePlugin: string; repository: string; paths: string[]; intent: string }): Promise<AgentClaimRow> {
        const [row] = await this.db
            .insert(agentClaims)
            .values(values)
            .onConflictDoUpdate({ target: [agentClaims.jobId, agentClaims.codePlugin, agentClaims.repository], set: { paths: values.paths, intent: values.intent, updatedAt: new Date(), releasedAt: null } })
            .returning();
        return row;
    }

    /** A claim only counts while its job runs. */
    async releaseForJob(jobId: string): Promise<void> {
        await this.db.update(agentClaims).set({ releasedAt: new Date() }).where(and(eq(agentClaims.jobId, jobId), isNull(agentClaims.releasedAt)));
    }

    async activeClaims(): Promise<AgentClaimRow[]> {
        return await this.db.select().from(agentClaims).where(isNull(agentClaims.releasedAt)).orderBy(desc(agentClaims.updatedAt));
    }

    async claimsForJobs(jobIds: readonly string[]): Promise<AgentClaimRow[]> {
        if (!jobIds.length) return [];
        return await this.db.select().from(agentClaims).where(and(inArray(agentClaims.jobId, [...jobIds]), isNull(agentClaims.releasedAt)));
    }

    // ---------------------------------------------------------------- messages
    async createMessage(values: MessageInput): Promise<AgentMessageRow> {
        const [row] = await this.db.insert(agentMessages).values(values).returning();
        return row;
    }

    /** What this job should hear: addressed to it, or to everyone in its project, since a moment ago (never its own). */
    async messagesFor(jobId: string, scope: string, since: Date, limit = 20): Promise<AgentMessageRow[]> {
        return await this.db
            .select()
            .from(agentMessages)
            .where(
                and(
                    gt(agentMessages.createdAt, since),
                    or(eq(agentMessages.toJobId, jobId), and(isNull(agentMessages.toJobId), eq(agentMessages.scope, scope))),
                    or(isNull(agentMessages.fromJobId), sql`${agentMessages.fromJobId} <> ${jobId}`),
                ),
            )
            .orderBy(desc(agentMessages.createdAt))
            .limit(limit);
    }

    async recentMessages(limit = 100): Promise<AgentMessageRow[]> {
        return await this.db.select().from(agentMessages).orderBy(desc(agentMessages.createdAt)).limit(limit);
    }

    async countMessagesFrom(jobId: string): Promise<number> {
        return (await this.db.select({ id: agentMessages.id }).from(agentMessages).where(eq(agentMessages.fromJobId, jobId))).length;
    }

    // ---------------------------------------------------------------- log
    async appendLog(values: LogInput): Promise<AgentOrchestratorLogRow> {
        const [row] = await this.db.insert(agentOrchestratorLog).values(values).returning();
        return row;
    }

    async listLog(limit = 100): Promise<AgentOrchestratorLogRow[]> {
        return await this.db.select().from(agentOrchestratorLog).orderBy(desc(agentOrchestratorLog.at)).limit(limit);
    }

    // ---------------------------------------------------------------- settings
    async mode(): Promise<string | null> {
        const [row] = await this.db.select().from(agentOrchestratorSettings).where(eq(agentOrchestratorSettings.id, 'default'));
        return row?.mode ?? null;
    }

    async setMode(mode: string, by: string): Promise<void> {
        await this.db
            .insert(agentOrchestratorSettings)
            .values({ id: 'default', mode, updatedBy: by })
            .onConflictDoUpdate({ target: agentOrchestratorSettings.id, set: { mode, updatedBy: by, updatedAt: new Date() } });
    }
}
