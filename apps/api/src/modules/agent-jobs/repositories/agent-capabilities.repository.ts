import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentCapabilityGrants, agentCapabilityRequests, type AgentCapabilityGrantRow, type AgentCapabilityRequestRow } from '@/config/drizzle/schema';

export type RequestValues = Omit<typeof agentCapabilityRequests.$inferInsert, 'id' | 'createdAt'>;
export type GrantValues = Omit<typeof agentCapabilityGrants.$inferInsert, 'id' | 'createdAt'>;

@Injectable()
export class AgentCapabilitiesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async createRequests(values: RequestValues[]): Promise<AgentCapabilityRequestRow[]> {
        if (!values.length) return [];
        return await this.db.insert(agentCapabilityRequests).values(values).returning();
    }

    async findRequest(id: string): Promise<AgentCapabilityRequestRow | null> {
        const [row] = await this.db.select().from(agentCapabilityRequests).where(eq(agentCapabilityRequests.id, id));
        return row ?? null;
    }

    async listRequests(limit = 100): Promise<AgentCapabilityRequestRow[]> {
        return await this.db.select().from(agentCapabilityRequests).orderBy(desc(agentCapabilityRequests.createdAt)).limit(limit);
    }

    async requestsForJob(jobId: string): Promise<AgentCapabilityRequestRow[]> {
        return await this.db.select().from(agentCapabilityRequests).where(eq(agentCapabilityRequests.jobId, jobId)).orderBy(agentCapabilityRequests.createdAt);
    }

    async pendingJobIds(jobIds: readonly string[]): Promise<Set<string>> {
        if (!jobIds.length) return new Set();
        const rows = await this.db.select({ jobId: agentCapabilityRequests.jobId }).from(agentCapabilityRequests).where(and(eq(agentCapabilityRequests.status, 'pending'), inArray(agentCapabilityRequests.jobId, [...jobIds])));
        return new Set(rows.map((row) => row.jobId));
    }

    /** Decides a request that is still pending; null when someone else got there first. */
    async decide(id: string, patch: { status: 'approved' | 'denied'; decidedBy: string; duration: string | null; note: string }): Promise<AgentCapabilityRequestRow | null> {
        const [row] = await this.db
            .update(agentCapabilityRequests)
            .set({ ...patch, decidedAt: new Date() })
            .where(and(eq(agentCapabilityRequests.id, id), eq(agentCapabilityRequests.status, 'pending')))
            .returning();
        return row ?? null;
    }

    async createGrant(values: GrantValues): Promise<AgentCapabilityGrantRow> {
        const [row] = await this.db.insert(agentCapabilityGrants).values(values).returning();
        return row;
    }

    /** Grants that apply to this job: its own, and its project's that have not expired. */
    async grantsFor(jobId: string, scope: string): Promise<AgentCapabilityGrantRow[]> {
        return await this.db
            .select()
            .from(agentCapabilityGrants)
            .where(or(eq(agentCapabilityGrants.jobId, jobId), and(eq(agentCapabilityGrants.scope, scope), isNull(agentCapabilityGrants.jobId), or(isNull(agentCapabilityGrants.expiresAt), gt(agentCapabilityGrants.expiresAt, new Date())))));
    }

    async listGrants(limit = 100): Promise<AgentCapabilityGrantRow[]> {
        return await this.db.select().from(agentCapabilityGrants).orderBy(desc(agentCapabilityGrants.createdAt)).limit(limit);
    }

    async revokeGrant(id: string): Promise<boolean> {
        const rows = await this.db.delete(agentCapabilityGrants).where(eq(agentCapabilityGrants.id, id)).returning({ id: agentCapabilityGrants.id });
        return rows.length > 0;
    }
}
