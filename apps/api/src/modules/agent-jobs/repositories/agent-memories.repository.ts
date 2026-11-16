import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentMemories, type AgentMemoryRow } from '@/config/drizzle/schema';

export type MemoryInput = Omit<typeof agentMemories.$inferInsert, 'id' | 'createdAt' | 'updatedAt' | 'uses'>;

/**
 * Feedback and archiving live in the existing `tags` array, in a reserved `@` namespace, so no schema migration is needed.
 * `cleanTags` rejects anything not starting with a letter, so a person or agent can never write one by accident.
 */
export const ARCHIVED_TAG = '@archived';
const FEEDBACK_TAG = /^@fb:(helpful|harmful):(\d+)$/;

export interface MemoryMeta {
    helpful: number;
    harmful: number;
    archived: boolean;
    /** The tags themselves, so an update can rewrite them without dropping the reserved ones. */
    reserved: string[];
}

/** Split a stored tag list into what people see and what the platform keeps. */
export function memoryMeta(tags: readonly string[] | null | undefined): MemoryMeta {
    let helpful = 0;
    let harmful = 0;
    let archived = false;
    const reserved: string[] = [];
    for (const tag of tags ?? []) {
        if (tag === ARCHIVED_TAG) {
            archived = true;
            reserved.push(tag);
            continue;
        }
        const feedback = FEEDBACK_TAG.exec(tag);
        if (!feedback) continue;
        const count = Math.max(0, Number(feedback[2]) || 0);
        if (feedback[1] === 'helpful') helpful = Math.max(helpful, count);
        else harmful = Math.max(harmful, count);
        reserved.push(`@fb:${feedback[1]}:${count}`);
    }
    return { helpful, harmful, archived, reserved };
}

/** The visible tags a memory reports, with the reserved ones hidden. */
export function userTags(tags: readonly string[] | null | undefined): string[] {
    return (tags ?? []).filter((tag) => tag !== ARCHIVED_TAG && !FEEDBACK_TAG.test(tag));
}

/** Visible tags plus the reserved ones, keeping feedback/archival when a person edits the tags. */
export function withMemoryMeta(tags: readonly string[], meta: Pick<MemoryMeta, 'helpful' | 'harmful' | 'archived'>): string[] {
    const reserved = [...(meta.archived ? [ARCHIVED_TAG] : []), ...(meta.helpful > 0 ? [`@fb:helpful:${meta.helpful}`] : []), ...(meta.harmful > 0 ? [`@fb:harmful:${meta.harmful}`] : [])];
    return [...new Set([...tags.filter((tag) => tag !== ARCHIVED_TAG && !FEEDBACK_TAG.test(tag)), ...reserved])];
}

/** Ranking nudge from what people voted: light, so a well-worded match still beats a popular but unrelated memory. */
export function feedbackBoost(tags: readonly string[] | null | undefined): number {
    const { helpful, harmful } = memoryMeta(tags);
    return Math.min(1.15, Math.max(0.85, 1 + 0.05 * (helpful - harmful)));
}

export interface MemoryListFilter {
    scope?: string;
    kind?: string;
    /** `used` keeps the ones a run was given, `unused` the ones it never was. */
    used?: 'used' | 'unused';
    archived?: 'include' | 'only' | 'exclude';
    limit?: number;
}

@Injectable()
export class AgentMemoriesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /** Memories of these scopes that have not expired or been archived: what retrieval chooses from. */
    async forScopes(scopes: readonly string[], limit = 400): Promise<AgentMemoryRow[]> {
        if (!scopes.length) return [];
        return await this.db
            .select()
            .from(agentMemories)
            .where(
                and(
                    inArray(agentMemories.scope, [...scopes]),
                    or(isNull(agentMemories.expiresAt), sql`${agentMemories.expiresAt} > now()`),
                    sql`not (${agentMemories.tags} @> ${JSON.stringify([ARCHIVED_TAG])}::jsonb)`,
                ),
            )
            .orderBy(desc(agentMemories.pinned), desc(agentMemories.updatedAt))
            .limit(limit);
    }

    async list(filter: MemoryListFilter = {}): Promise<AgentMemoryRow[]> {
        const archived = filter.archived ?? 'exclude';
        const marker = JSON.stringify([ARCHIVED_TAG]);
        const where = and(
            filter.scope ? eq(agentMemories.scope, filter.scope) : undefined,
            filter.kind ? eq(agentMemories.kind, filter.kind) : undefined,
            filter.used === 'used' ? sql`${agentMemories.uses} > 0` : filter.used === 'unused' ? sql`${agentMemories.uses} = 0` : undefined,
            archived === 'only' ? sql`${agentMemories.tags} @> ${marker}::jsonb` : archived === 'exclude' ? sql`not (${agentMemories.tags} @> ${marker}::jsonb)` : undefined,
        );
        return await this.db
            .select()
            .from(agentMemories)
            .where(where)
            .orderBy(desc(agentMemories.pinned), desc(agentMemories.updatedAt))
            .limit(filter.limit ?? 200);
    }

    async find(id: string): Promise<AgentMemoryRow | null> {
        const [row] = await this.db.select().from(agentMemories).where(eq(agentMemories.id, id));
        return row ?? null;
    }

    async create(values: MemoryInput): Promise<AgentMemoryRow> {
        const [row] = await this.db.insert(agentMemories).values(values).returning();
        return row;
    }

    async update(id: string, values: Partial<MemoryInput>): Promise<AgentMemoryRow | null> {
        const [row] = await this.db.update(agentMemories).set({ ...values, updatedAt: new Date() }).where(eq(agentMemories.id, id)).returning();
        return row ?? null;
    }

    async remove(id: string): Promise<boolean> {
        return (await this.db.delete(agentMemories).where(eq(agentMemories.id, id)).returning()).length > 0;
    }

    /** Count one vote. Read-modify-write: two people voting at the same instant may lose one vote, which is fine here. */
    async vote(id: string, vote: 'helpful' | 'harmful'): Promise<AgentMemoryRow | null> {
        const row = await this.find(id);
        if (!row) return null;
        const meta = memoryMeta(row.tags);
        const next = vote === 'helpful' ? { ...meta, helpful: meta.helpful + 1 } : { ...meta, harmful: meta.harmful + 1 };
        return await this.update(id, { tags: withMemoryMeta(userTags(row.tags), next) });
    }

    /** Archive or restore a batch. Returns how many rows actually changed. */
    async setArchived(ids: readonly string[], archived: boolean): Promise<number> {
        if (!ids.length) return 0;
        const rows = await this.db.select().from(agentMemories).where(inArray(agentMemories.id, [...ids]));
        let changed = 0;
        for (const row of rows) {
            const meta = memoryMeta(row.tags);
            if (meta.archived === archived) continue;
            const next = { ...meta, archived };
            if (await this.update(row.id, { tags: withMemoryMeta(userTags(row.tags), next) })) changed += 1;
        }
        return changed;
    }

    /** How many runs a memory has been given to (shown in the dashboard, so unused ones can be pruned). */
    async bumpUses(ids: readonly string[]): Promise<void> {
        if (!ids.length) return;
        await this.db.update(agentMemories).set({ uses: sql`${agentMemories.uses} + 1` }).where(inArray(agentMemories.id, [...ids]));
    }

    async countFromJob(jobId: string): Promise<number> {
        const rows = await this.db.select({ id: agentMemories.id }).from(agentMemories).where(eq(agentMemories.sourceJobId, jobId));
        return rows.length;
    }

    async removeExpired(): Promise<number> {
        return (await this.db.delete(agentMemories).where(and(sql`${agentMemories.expiresAt} is not null`, lt(agentMemories.expiresAt, new Date()))).returning()).length;
    }
}
