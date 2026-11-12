import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentBindings } from '@/config/drizzle/schema';

export type AgentBinding = typeof agentBindings.$inferSelect;

@Injectable()
export class AgentBindingsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentBinding[]> {
        return await this.db.select().from(agentBindings).orderBy(asc(agentBindings.sourcePlugin), asc(agentBindings.sourceScope));
    }

    async find(sourcePlugin: string, sourceScope: string): Promise<AgentBinding | null> {
        const [row] = await this.db
            .select()
            .from(agentBindings)
            .where(and(eq(agentBindings.sourcePlugin, sourcePlugin), eq(agentBindings.sourceScope, sourceScope)));
        return row ?? null;
    }

    async upsert(values: { sourcePlugin: string; sourceScope: string; codePlugin: string; codeRepository: string; baseBranch: string | null; enabled: boolean; updatedBy: string }): Promise<AgentBinding> {
        const [row] = await this.db
            .insert(agentBindings)
            .values(values)
            .onConflictDoUpdate({ target: [agentBindings.sourcePlugin, agentBindings.sourceScope], set: { ...values, updatedAt: new Date() } })
            .returning();
        return row;
    }

    async remove(id: string): Promise<boolean> {
        const rows = await this.db.delete(agentBindings).where(eq(agentBindings.id, id)).returning();
        return rows.length > 0;
    }
}
