import { Injectable } from '@nestjs/common';
import { and, desc, eq, like } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentPlatformSettings, type AgentPlatformSettingRow } from '@/config/drizzle/schema';

/**
 * Team jobs views live in the platform settings table so sharing them needs no migration: one row per view, keyed
 * `job-view:<id>`, value is the JSON document. The settings registry ignores unknown keys.
 */
export const JOB_VIEW_KEY_PREFIX = 'job-view:';
const SCOPE = 'global';

@Injectable()
export class JobSavedViewsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentPlatformSettingRow[]> {
        return await this.db
            .select()
            .from(agentPlatformSettings)
            .where(like(agentPlatformSettings.key, `${JOB_VIEW_KEY_PREFIX}%`))
            .orderBy(desc(agentPlatformSettings.updatedAt));
    }

    async find(id: string): Promise<AgentPlatformSettingRow | null> {
        const [row] = await this.db
            .select()
            .from(agentPlatformSettings)
            .where(and(eq(agentPlatformSettings.key, `${JOB_VIEW_KEY_PREFIX}${id}`), eq(agentPlatformSettings.scope, SCOPE)));
        return row ?? null;
    }

    async upsert(id: string, value: string, actor: string): Promise<AgentPlatformSettingRow> {
        const key = `${JOB_VIEW_KEY_PREFIX}${id}`;
        const [row] = await this.db
            .insert(agentPlatformSettings)
            .values({ key, scope: SCOPE, value, updatedBy: actor })
            .onConflictDoUpdate({ target: [agentPlatformSettings.key, agentPlatformSettings.scope], set: { value, updatedBy: actor, updatedAt: new Date() } })
            .returning();
        return row!;
    }

    async remove(id: string): Promise<boolean> {
        const rows = await this.db
            .delete(agentPlatformSettings)
            .where(and(eq(agentPlatformSettings.key, `${JOB_VIEW_KEY_PREFIX}${id}`), eq(agentPlatformSettings.scope, SCOPE)))
            .returning();
        return rows.length > 0;
    }
}
