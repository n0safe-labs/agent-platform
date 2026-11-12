import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentPluginConfigs, agentPluginKv } from '@/config/drizzle/schema';
import type { AgentPluginConfig } from '@/config/drizzle/schema';
import { and } from 'drizzle-orm';

/** Persistence for plugin settings and the plugin key-value store. */
export interface PluginConfigStorage {
    find(pluginId: string): Promise<AgentPluginConfig | null>;
    list(): Promise<AgentPluginConfig[]>;
    upsert(pluginId: string, values: { enabled?: boolean; values?: Record<string, string | number | boolean | string[]>; secretsEnc?: Record<string, string>; updatedBy?: string | null }): Promise<AgentPluginConfig>;
    kvGet(pluginId: string, key: string): Promise<unknown | null>;
    kvSet(pluginId: string, key: string, value: unknown): Promise<void>;
    kvDelete(pluginId: string, key: string): Promise<void>;
}

@Injectable()
export class PluginConfigRepository implements PluginConfigStorage {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async find(pluginId: string): Promise<AgentPluginConfig | null> {
        const [row] = await this.db.select().from(agentPluginConfigs).where(eq(agentPluginConfigs.pluginId, pluginId)).limit(1);
        return row ?? null;
    }

    async list(): Promise<AgentPluginConfig[]> {
        return await this.db.select().from(agentPluginConfigs);
    }

    async upsert(
        pluginId: string,
        values: { enabled?: boolean; values?: Record<string, string | number | boolean | string[]>; secretsEnc?: Record<string, string>; updatedBy?: string | null },
    ): Promise<AgentPluginConfig> {
        const [row] = await this.db
            .insert(agentPluginConfigs)
            .values({ pluginId, ...values })
            .onConflictDoUpdate({ target: agentPluginConfigs.pluginId, set: { ...values, updatedAt: new Date() } })
            .returning();
        return row;
    }

    async kvGet(pluginId: string, key: string): Promise<unknown | null> {
        const [row] = await this.db
            .select()
            .from(agentPluginKv)
            .where(and(eq(agentPluginKv.pluginId, pluginId), eq(agentPluginKv.key, key)))
            .limit(1);
        return row ? row.value : null;
    }

    async kvSet(pluginId: string, key: string, value: unknown): Promise<void> {
        await this.db
            .insert(agentPluginKv)
            .values({ pluginId, key, value })
            .onConflictDoUpdate({ target: [agentPluginKv.pluginId, agentPluginKv.key], set: { value, updatedAt: new Date() } });
    }

    async kvDelete(pluginId: string, key: string): Promise<void> {
        await this.db.delete(agentPluginKv).where(and(eq(agentPluginKv.pluginId, pluginId), eq(agentPluginKv.key, key)));
    }
}

export const PLUGIN_CONFIG_STORAGE = 'PLUGIN_CONFIG_STORAGE';
