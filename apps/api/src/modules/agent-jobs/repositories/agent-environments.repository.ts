import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import {
    agentEnvironmentLinks,
    agentEnvironmentRequests,
    agentEnvironments,
    type AgentEnvironmentLinkRow,
    agentTestRuns,
    type AgentEnvironmentRequestRow,
    type AgentEnvironmentRow,
    type AgentTestRunRow,
} from '@/config/drizzle/schema';

export type EnvironmentValues = Omit<typeof agentEnvironments.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>;
export type EnvironmentLinkValues = Omit<typeof agentEnvironmentLinks.$inferInsert, 'id' | 'createdAt'>;
export type TestRunValues = Omit<typeof agentTestRuns.$inferInsert, 'id' | 'createdAt'>;

/** Environments, the requests agents make for new ones, and the test runs that checked them. */
@Injectable()
export class AgentEnvironmentsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    // ---------------------------------------------------------------- environments
    /**
     * The environments of these scopes, plus the ones that list any of `alsoServing` in `applies_to` (an environment that serves
     * other projects or repositories than the one it was registered in).
     */
    async forScopes(scopes: readonly string[], alsoServing: readonly string[] = []): Promise<AgentEnvironmentRow[]> {
        if (!scopes.length) return [];
        const reach = [inArray(agentEnvironments.scope, [...scopes]), ...alsoServing.map((scope) => sql`${agentEnvironments.appliesTo} @> ${JSON.stringify([scope])}::jsonb`)];
        return await this.db.select().from(agentEnvironments).where(and(or(...reach), ne(agentEnvironments.status, 'retired'))).orderBy(agentEnvironments.scope, agentEnvironments.name);
    }

    async list(): Promise<AgentEnvironmentRow[]> {
        return await this.db.select().from(agentEnvironments).orderBy(agentEnvironments.scope, agentEnvironments.name);
    }

    async find(id: string): Promise<AgentEnvironmentRow | null> {
        const [row] = await this.db.select().from(agentEnvironments).where(eq(agentEnvironments.id, id));
        return row ?? null;
    }

    async findByName(scope: string, name: string): Promise<AgentEnvironmentRow | null> {
        const [row] = await this.db.select().from(agentEnvironments).where(and(eq(agentEnvironments.scope, scope), eq(agentEnvironments.name, name)));
        return row ?? null;
    }

    async insert(values: EnvironmentValues): Promise<AgentEnvironmentRow> {
        const [row] = await this.db.insert(agentEnvironments).values(values).returning();
        return row;
    }

    async update(id: string, patch: Partial<EnvironmentValues>): Promise<AgentEnvironmentRow | null> {
        const [row] = await this.db.update(agentEnvironments).set({ ...patch, updatedAt: new Date() }).where(eq(agentEnvironments.id, id)).returning();
        return row ?? null;
    }

    async remove(id: string): Promise<boolean> {
        await this.db.delete(agentEnvironmentLinks).where(eq(agentEnvironmentLinks.environmentId, id));
        const rows = await this.db.delete(agentEnvironments).where(eq(agentEnvironments.id, id)).returning({ id: agentEnvironments.id });
        return rows.length > 0;
    }

    // ---------------------------------------------------------------- links
    async linksFor(environmentIds: readonly string[]): Promise<AgentEnvironmentLinkRow[]> {
        if (!environmentIds.length) return [];
        return await this.db.select().from(agentEnvironmentLinks).where(inArray(agentEnvironmentLinks.environmentId, [...environmentIds])).orderBy(asc(agentEnvironmentLinks.createdAt));
    }

    async insertLink(values: EnvironmentLinkValues): Promise<AgentEnvironmentLinkRow> {
        const [row] = await this.db.insert(agentEnvironmentLinks).values(values).returning();
        return row;
    }

    async removeLink(id: string): Promise<boolean> {
        const rows = await this.db.delete(agentEnvironmentLinks).where(eq(agentEnvironmentLinks.id, id)).returning({ id: agentEnvironmentLinks.id });
        return rows.length > 0;
    }

    // ---------------------------------------------------------------- requests
    async insertRequest(values: { scope: string; jobId: string | null; need: string; reason: string }): Promise<AgentEnvironmentRequestRow> {
        const [row] = await this.db.insert(agentEnvironmentRequests).values(values).returning();
        return row;
    }

    async listRequests(limit = 60): Promise<AgentEnvironmentRequestRow[]> {
        return await this.db.select().from(agentEnvironmentRequests).orderBy(desc(agentEnvironmentRequests.createdAt)).limit(limit);
    }

    async openRequestsFor(scope: string): Promise<AgentEnvironmentRequestRow[]> {
        return await this.db.select().from(agentEnvironmentRequests).where(and(eq(agentEnvironmentRequests.scope, scope), eq(agentEnvironmentRequests.status, 'open')));
    }

    async resolveRequest(id: string, patch: { status: 'resolved' | 'declined'; resolvedBy: string; resolvedEnvironmentId?: string | null }): Promise<AgentEnvironmentRequestRow | null> {
        const [row] = await this.db
            .update(agentEnvironmentRequests)
            .set({ status: patch.status, resolvedBy: patch.resolvedBy, resolvedEnvironmentId: patch.resolvedEnvironmentId ?? null, resolvedAt: new Date() })
            .where(eq(agentEnvironmentRequests.id, id))
            .returning();
        return row ?? null;
    }

    // ---------------------------------------------------------------- test runs
    async insertRun(values: TestRunValues): Promise<AgentTestRunRow> {
        const [row] = await this.db.insert(agentTestRuns).values(values).returning();
        return row;
    }

    async recentRuns(limit = 40): Promise<AgentTestRunRow[]> {
        return await this.db.select().from(agentTestRuns).orderBy(desc(agentTestRuns.createdAt)).limit(limit);
    }

    async runsForJob(jobId: string): Promise<AgentTestRunRow[]> {
        return await this.db.select().from(agentTestRuns).where(eq(agentTestRuns.jobId, jobId)).orderBy(desc(agentTestRuns.createdAt));
    }
}
