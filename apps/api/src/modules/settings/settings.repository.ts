import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentOrchestratorSettings, agentPlatformSettings, agentSettingsAudit, type AgentPlatformSettingRow, type AgentSettingsAuditRow } from '@/config/drizzle/schema';
import type { SettingValue } from './settings-registry';

@Injectable()
export class SettingsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentPlatformSettingRow[]> {
        return await this.db.select().from(agentPlatformSettings);
    }

    async find(key: string, scope: string): Promise<AgentPlatformSettingRow | null> {
        const [row] = await this.db.select().from(agentPlatformSettings).where(and(eq(agentPlatformSettings.key, key), eq(agentPlatformSettings.scope, scope)));
        return row ?? null;
    }

    /** Store a value and its audit entry together. */
    async upsert(key: string, scope: string, value: SettingValue, actor: string, old: SettingValue | null): Promise<void> {
        await this.db.transaction(async (tx) => {
            await tx
                .insert(agentPlatformSettings)
                .values({ key, scope, value, updatedBy: actor })
                .onConflictDoUpdate({ target: [agentPlatformSettings.key, agentPlatformSettings.scope], set: { value, updatedBy: actor, updatedAt: new Date() } });
            await tx.insert(agentSettingsAudit).values({ key, scope, old, new: value, actor });
        });
    }

    async remove(key: string, scope: string, actor: string, old: SettingValue | null): Promise<void> {
        await this.db.transaction(async (tx) => {
            await tx.delete(agentPlatformSettings).where(and(eq(agentPlatformSettings.key, key), eq(agentPlatformSettings.scope, scope)));
            await tx.insert(agentSettingsAudit).values({ key, scope, old, new: null, actor });
        });
    }

    async audit(entry: { key: string; scope: string; old: SettingValue | null; new: SettingValue | null; actor: string }): Promise<void> {
        await this.db.insert(agentSettingsAudit).values(entry);
    }

    async listAudit(limit: number): Promise<AgentSettingsAuditRow[]> {
        return await this.db.select().from(agentSettingsAudit).orderBy(desc(agentSettingsAudit.at)).limit(limit);
    }

    /** The orchestrator's mode lives in its own single-row table; a reset removes that row so the environment applies again. */
    async clearOrchestratorMode(): Promise<void> {
        await this.db.delete(agentOrchestratorSettings).where(eq(agentOrchestratorSettings.id, 'default'));
    }
}
