import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentProjectPolicies } from '@/config/drizzle/schema';
import type { AgentProjectPolicy, NewAgentProjectPolicy } from '@/config/drizzle/schema';

@Injectable()
export class AgentProjectPoliciesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentProjectPolicy[]> {
        return await this.db.select().from(agentProjectPolicies);
    }

    async get(projectId: string): Promise<AgentProjectPolicy | null> {
        const [row] = await this.db.select().from(agentProjectPolicies).where(eq(agentProjectPolicies.projectId, projectId));
        return row ?? null;
    }

    async upsert(values: NewAgentProjectPolicy): Promise<AgentProjectPolicy> {
        const [row] = await this.db
            .insert(agentProjectPolicies)
            .values(values)
            .onConflictDoUpdate({ target: agentProjectPolicies.projectId, set: { ...values, updatedAt: new Date() } })
            .returning();
        return row;
    }

    async remove(projectId: string): Promise<boolean> {
        const rows = await this.db.delete(agentProjectPolicies).where(eq(agentProjectPolicies.projectId, projectId)).returning();
        return rows.length > 0;
    }
}
