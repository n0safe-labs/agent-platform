import { Injectable } from '@nestjs/common';
import { asc, eq, max } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentProviderRules } from '@/config/drizzle/schema';

export type AgentProviderRule = typeof agentProviderRules.$inferSelect;
export type AgentProviderRuleInput = Omit<typeof agentProviderRules.$inferInsert, 'id' | 'position' | 'createdAt' | 'updatedAt'>;

@Injectable()
export class AgentProviderRulesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentProviderRule[]> {
        return await this.db.select().from(agentProviderRules).orderBy(asc(agentProviderRules.position), asc(agentProviderRules.createdAt));
    }

    /** New rules go last. */
    async create(values: AgentProviderRuleInput): Promise<AgentProviderRule> {
        const [top] = await this.db.select({ value: max(agentProviderRules.position) }).from(agentProviderRules);
        const [row] = await this.db
            .insert(agentProviderRules)
            .values({ ...values, position: (top?.value ?? -1) + 1 })
            .returning();
        return row;
    }

    async update(id: string, values: AgentProviderRuleInput): Promise<AgentProviderRule | null> {
        const [row] = await this.db
            .update(agentProviderRules)
            .set({ ...values, updatedAt: new Date() })
            .where(eq(agentProviderRules.id, id))
            .returning();
        return row ?? null;
    }

    async remove(id: string): Promise<boolean> {
        const rows = await this.db.delete(agentProviderRules).where(eq(agentProviderRules.id, id)).returning();
        return rows.length > 0;
    }

    /** Positions become 0..n-1 in the order given; ids not listed keep their relative order after them. */
    async reorder(orderedIds: string[]): Promise<void> {
        const all = await this.list();
        const known = new Set(all.map((rule) => rule.id));
        const first = orderedIds.filter((id) => known.has(id));
        const rest = all.map((rule) => rule.id).filter((id) => !first.includes(id));
        let position = 0;
        for (const id of [...first, ...rest]) {
            await this.db.update(agentProviderRules).set({ position, updatedAt: new Date() }).where(eq(agentProviderRules.id, id));
            position += 1;
        }
    }
}
