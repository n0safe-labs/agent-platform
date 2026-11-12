import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentRepositoryConfigs } from '@/config/drizzle/schema';
import type { NewAgentRepositoryConfig } from '@/config/drizzle/schema';

export type AgentRepositoryConfig = typeof agentRepositoryConfigs.$inferSelect;

@Injectable()
export class AgentRepositoryConfigsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentRepositoryConfig[]> {
        return await this.db.select().from(agentRepositoryConfigs).orderBy(desc(agentRepositoryConfigs.updatedAt));
    }

    /** The policy of one work scope (a repository, a project) on one platform. */
    async findByScope(sourcePlugin: string, scope: string): Promise<AgentRepositoryConfig | null> {
        const [row] = await this.db
            .select()
            .from(agentRepositoryConfigs)
            .where(and(eq(agentRepositoryConfigs.sourcePlugin, sourcePlugin), eq(agentRepositoryConfigs.repositoryFullName, scope)));
        return row ?? null;
    }

    async upsert(
        sourcePlugin: string,
        scope: string,
        values: Partial<NewAgentRepositoryConfig>,
    ): Promise<AgentRepositoryConfig> {
        const [row] = await this.db
            .insert(agentRepositoryConfigs)
            .values({ sourcePlugin, repositoryFullName: scope, ...values })
            .onConflictDoUpdate({
                target: [agentRepositoryConfigs.sourcePlugin, agentRepositoryConfigs.repositoryFullName],
                set: { ...values, updatedAt: new Date() },
            })
            .returning();
        return row;
    }
}
