import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentPlatformSettings } from '@/config/drizzle/schema';
import type { PromptSectionToggles } from '@agent-platform/api-contracts';
import { normalizeToggles, PROMPT_SECTIONS } from './prompt-preview.logic';

/** `prompt.section.<name>` in the platform settings table, per project scope. No schema change: the store is generic. */
export const SECTION_KEY_PREFIX = 'prompt.section.';
export const sectionKey = (name: string): string => `${SECTION_KEY_PREFIX}${name}`;

/**
 * Where a project's prompt-section choices live. They are read on every run (one indexed select) and written from the
 * preview page; an absent row means "on", so a project only stores what it changed.
 */
@Injectable()
export class PromptSectionsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async read(scope: string): Promise<unknown> {
        const rows = await this.db
            .select()
            .from(agentPlatformSettings)
            .where(and(eq(agentPlatformSettings.scope, scope), inArray(agentPlatformSettings.key, PROMPT_SECTIONS.map(sectionKey))));
        return Object.fromEntries(rows.map((row) => [row.key.slice(SECTION_KEY_PREFIX.length), row.value]));
    }

    async write(scope: string, toggles: PromptSectionToggles, actor: string): Promise<void> {
        const normalized = normalizeToggles(toggles);
        await this.db.transaction(async (tx) => {
            for (const name of PROMPT_SECTIONS) {
                await tx
                    .insert(agentPlatformSettings)
                    .values({ key: sectionKey(name), scope, value: normalized[name], updatedBy: actor })
                    .onConflictDoUpdate({
                        target: [agentPlatformSettings.key, agentPlatformSettings.scope],
                        set: { value: normalized[name], updatedBy: actor, updatedAt: new Date() },
                    });
            }
        });
    }
}
