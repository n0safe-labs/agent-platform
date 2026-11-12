import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentRepoAccessRequests, agentScopeRepositories, type AgentRepoAccessRequest, type AgentScopeRepository } from '@/config/drizzle/schema';

export type { AgentRepoAccessRequest, AgentScopeRepository };
export type RepoAccessMode = 'read' | 'write';

/** Project repositories (standing grants) and the agent's access requests (per-job asks). */
@Injectable()
export class AgentProjectAccessRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    // ---------------------------------------------------------------- project repositories
    async listRepositories(sourcePlugin?: string, sourceScope?: string): Promise<AgentScopeRepository[]> {
        const where =
            sourcePlugin && sourceScope
                ? and(eq(agentScopeRepositories.sourcePlugin, sourcePlugin), eq(agentScopeRepositories.sourceScope, sourceScope))
                : undefined;
        return await this.db
            .select()
            .from(agentScopeRepositories)
            .where(where)
            .orderBy(asc(agentScopeRepositories.sourcePlugin), asc(agentScopeRepositories.sourceScope), asc(agentScopeRepositories.repository));
    }

    async upsertRepository(values: {
        sourcePlugin: string;
        sourceScope: string;
        codePlugin: string;
        repository: string;
        access: RepoAccessMode;
        purpose: string;
        baseBranch: string | null;
        updatedBy: string;
    }): Promise<AgentScopeRepository> {
        const [row] = await this.db
            .insert(agentScopeRepositories)
            .values(values)
            .onConflictDoUpdate({
                target: [agentScopeRepositories.sourcePlugin, agentScopeRepositories.sourceScope, agentScopeRepositories.codePlugin, agentScopeRepositories.repository],
                set: { access: values.access, purpose: values.purpose, baseBranch: values.baseBranch, updatedBy: values.updatedBy, updatedAt: new Date() },
            })
            .returning();
        return row;
    }

    async removeRepository(id: string): Promise<boolean> {
        return (await this.db.delete(agentScopeRepositories).where(eq(agentScopeRepositories.id, id)).returning()).length > 0;
    }

    // ---------------------------------------------------------------- access requests
    async createRequests(rows: Array<Omit<typeof agentRepoAccessRequests.$inferInsert, 'id' | 'createdAt'>>): Promise<AgentRepoAccessRequest[]> {
        if (!rows.length) return [];
        return await this.db.insert(agentRepoAccessRequests).values(rows).returning();
    }

    async listRequests(statuses?: string[], limit = 100): Promise<AgentRepoAccessRequest[]> {
        return await this.db
            .select()
            .from(agentRepoAccessRequests)
            .where(statuses?.length ? inArray(agentRepoAccessRequests.status, statuses) : undefined)
            .orderBy(desc(agentRepoAccessRequests.createdAt))
            .limit(limit);
    }

    async requestsForJob(jobId: string): Promise<AgentRepoAccessRequest[]> {
        return await this.db.select().from(agentRepoAccessRequests).where(eq(agentRepoAccessRequests.jobId, jobId)).orderBy(asc(agentRepoAccessRequests.createdAt));
    }

    /** Which of these jobs have an access request nobody has decided yet. */
    async pendingJobIds(jobIds: string[]): Promise<Set<string>> {
        if (!jobIds.length) return new Set();
        const rows = await this.db
            .selectDistinct({ jobId: agentRepoAccessRequests.jobId })
            .from(agentRepoAccessRequests)
            .where(and(inArray(agentRepoAccessRequests.jobId, jobIds), eq(agentRepoAccessRequests.status, 'pending')));
        return new Set(rows.map((row) => row.jobId));
    }

    async findRequest(id: string): Promise<AgentRepoAccessRequest | null> {
        const [row] = await this.db.select().from(agentRepoAccessRequests).where(eq(agentRepoAccessRequests.id, id));
        return row ?? null;
    }

    /** Compare-and-set: only a pending request can be decided, so two admins cannot decide it twice. */
    async decide(id: string, patch: { status: 'approved' | 'denied'; remember: boolean; decidedBy: string }): Promise<AgentRepoAccessRequest | null> {
        const [row] = await this.db
            .update(agentRepoAccessRequests)
            .set({ ...patch, decidedAt: new Date() })
            .where(and(eq(agentRepoAccessRequests.id, id), eq(agentRepoAccessRequests.status, 'pending')))
            .returning();
        return row ?? null;
    }
}
