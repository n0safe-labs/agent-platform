import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentPlatformLinks, type AgentPlatformLinkRow } from '@/config/drizzle/schema';

export type PlatformLinkInput = Omit<typeof agentPlatformLinks.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>;

@Injectable()
export class AgentPlatformLinksRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentPlatformLinkRow[]> {
        return await this.db.select().from(agentPlatformLinks).orderBy(asc(agentPlatformLinks.position), asc(agentPlatformLinks.createdAt));
    }

    async create(values: PlatformLinkInput): Promise<AgentPlatformLinkRow> {
        const [row] = await this.db.insert(agentPlatformLinks).values(values).returning();
        return row;
    }

    async update(id: string, values: Partial<PlatformLinkInput>): Promise<AgentPlatformLinkRow | null> {
        const [row] = await this.db.update(agentPlatformLinks).set({ ...values, updatedAt: new Date() }).where(eq(agentPlatformLinks.id, id)).returning();
        return row ?? null;
    }

    async remove(id: string): Promise<boolean> {
        return (await this.db.delete(agentPlatformLinks).where(eq(agentPlatformLinks.id, id)).returning()).length > 0;
    }
}
