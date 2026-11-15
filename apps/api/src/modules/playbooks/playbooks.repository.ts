import { Injectable } from '@nestjs/common';
import { asc, eq, inArray } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentPlaybooks, type AgentPlaybookRow, type NewAgentPlaybookRow } from '@/config/drizzle/schema';

@Injectable()
export class PlaybooksRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(scopes?: readonly string[]): Promise<AgentPlaybookRow[]> {
        const query = this.db.select().from(agentPlaybooks);
        const rows = await (scopes ? query.where(inArray(agentPlaybooks.scope, [...scopes])) : query).orderBy(asc(agentPlaybooks.category), asc(agentPlaybooks.name));
        return rows;
    }

    async find(id: string): Promise<AgentPlaybookRow | null> {
        if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
        const [row] = await this.db.select().from(agentPlaybooks).where(eq(agentPlaybooks.id, id));
        return row ?? null;
    }

    async findBySlug(slug: string): Promise<AgentPlaybookRow | null> {
        const [row] = await this.db.select().from(agentPlaybooks).where(eq(agentPlaybooks.slug, slug));
        return row ?? null;
    }

    async insert(values: NewAgentPlaybookRow): Promise<AgentPlaybookRow> {
        const [row] = await this.db.insert(agentPlaybooks).values(values).returning();
        return row!;
    }

    async update(id: string, values: Partial<NewAgentPlaybookRow>): Promise<AgentPlaybookRow | null> {
        const [row] = await this.db.update(agentPlaybooks).set({ ...values, updatedAt: new Date() }).where(eq(agentPlaybooks.id, id)).returning();
        return row ?? null;
    }

    async updateBySlug(slug: string, values: Partial<NewAgentPlaybookRow>): Promise<void> {
        await this.db.update(agentPlaybooks).set(values).where(eq(agentPlaybooks.slug, slug));
    }

    async remove(id: string): Promise<void> {
        await this.db.delete(agentPlaybooks).where(eq(agentPlaybooks.id, id));
    }
}
