import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentMcpServers } from '@/config/drizzle/schema';

export type AgentMcpServer = typeof agentMcpServers.$inferSelect;

export interface AgentMcpServerValues {
    name: string;
    url: string;
    tokenEnc: string | null;
    enabled: boolean;
}

@Injectable()
export class AgentMcpServersRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentMcpServer[]> {
        return await this.db.select().from(agentMcpServers).orderBy(asc(agentMcpServers.name));
    }

    async listEnabled(): Promise<AgentMcpServer[]> {
        return await this.db.select().from(agentMcpServers).where(eq(agentMcpServers.enabled, true)).orderBy(asc(agentMcpServers.name));
    }

    async findById(id: string): Promise<AgentMcpServer | null> {
        const [row] = await this.db.select().from(agentMcpServers).where(eq(agentMcpServers.id, id));
        return row ?? null;
    }

    async findByName(name: string): Promise<AgentMcpServer | null> {
        const [row] = await this.db.select().from(agentMcpServers).where(eq(agentMcpServers.name, name));
        return row ?? null;
    }

    async insert(values: AgentMcpServerValues): Promise<AgentMcpServer> {
        const [row] = await this.db.insert(agentMcpServers).values(values).returning();
        return row;
    }

    async update(id: string, values: AgentMcpServerValues): Promise<AgentMcpServer> {
        const [row] = await this.db
            .update(agentMcpServers)
            .set({ ...values, updatedAt: new Date() })
            .where(eq(agentMcpServers.id, id))
            .returning();
        return row;
    }

    async remove(id: string): Promise<boolean> {
        const rows = await this.db.delete(agentMcpServers).where(eq(agentMcpServers.id, id)).returning();
        return rows.length > 0;
    }
}
