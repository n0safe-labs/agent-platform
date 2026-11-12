import { Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentScopedSettings, type AgentScopedSettingRow } from '@/config/drizzle/schema';

export type ScopedSettingInput = Omit<typeof agentScopedSettings.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>;

@Injectable()
export class AgentScopedSettingsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentScopedSettingRow[]> {
        return await this.db.select().from(agentScopedSettings).orderBy(asc(agentScopedSettings.level), asc(agentScopedSettings.position), asc(agentScopedSettings.createdAt));
    }

    async create(values: ScopedSettingInput): Promise<AgentScopedSettingRow> {
        const [row] = await this.db.insert(agentScopedSettings).values(values).returning();
        return row;
    }

    async update(id: string, values: Partial<ScopedSettingInput>): Promise<AgentScopedSettingRow | null> {
        const [row] = await this.db.update(agentScopedSettings).set({ ...values, updatedAt: new Date() }).where(eq(agentScopedSettings.id, id)).returning();
        return row ?? null;
    }

    async remove(id: string): Promise<boolean> {
        return (await this.db.delete(agentScopedSettings).where(eq(agentScopedSettings.id, id)).returning()).length > 0;
    }
}
