import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentMemories, type AgentMemoryRow } from '@/config/drizzle/schema';

export type MemoryInput = Omit<typeof agentMemories.$inferInsert, 'id' | 'createdAt' | 'updatedAt' | 'uses'>;

@Injectable()
export class AgentMemoriesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /** Memories of these scopes that have not expired: what retrieval chooses from. */
    async forScopes(scopes: readonly string[], limit = 400): Promise<AgentMemoryRow[]> {
        if (!scopes.length) return [];
        return await this.db
            .select()
            .from(agentMemories)
            .where(and(inArray(agentMemories.scope, [...scopes]), or(isNull(agentMemories.expiresAt), sql`${agentMemories.expiresAt} > now()`)))
            .orderBy(desc(agentMemories.pinned), desc(agentMemories.updatedAt))
            .limit(limit);
    }

    async list(filter: { scope?: string; limit?: number } = {}): Promise<AgentMemoryRow[]> {
        return await this.db
            .select()
            .from(agentMemories)
            .where(filter.scope ? eq(agentMemories.scope, filter.scope) : undefined)
            .orderBy(desc(agentMemories.pinned), desc(agentMemories.updatedAt))
            .limit(filter.limit ?? 200);
    }

    async find(id: string): Promise<AgentMemoryRow | null> {
        const [row] = await this.db.select().from(agentMemories).where(eq(agentMemories.id, id));
        return row ?? null;
    }

    async create(values: MemoryInput): Promise<AgentMemoryRow> {
        const [row] = await this.db.insert(agentMemories).values(values).returning();
        return row;
    }

    async update(id: string, values: Partial<MemoryInput>): Promise<AgentMemoryRow | null> {
        const [row] = await this.db.update(agentMemories).set({ ...values, updatedAt: new Date() }).where(eq(agentMemories.id, id)).returning();
        return row ?? null;
    }

    async remove(id: string): Promise<boolean> {
        return (await this.db.delete(agentMemories).where(eq(agentMemories.id, id)).returning()).length > 0;
    }

    /** How many runs a memory has been given to (shown in the dashboard, so unused ones can be pruned). */
    async bumpUses(ids: readonly string[]): Promise<void> {
        if (!ids.length) return;
        await this.db.update(agentMemories).set({ uses: sql`${agentMemories.uses} + 1` }).where(inArray(agentMemories.id, [...ids]));
    }

    async countFromJob(jobId: string): Promise<number> {
        const rows = await this.db.select({ id: agentMemories.id }).from(agentMemories).where(eq(agentMemories.sourceJobId, jobId));
        return rows.length;
    }

    async removeExpired(): Promise<number> {
        return (await this.db.delete(agentMemories).where(and(sql`${agentMemories.expiresAt} is not null`, lt(agentMemories.expiresAt, new Date()))).returning()).length;
    }
}
