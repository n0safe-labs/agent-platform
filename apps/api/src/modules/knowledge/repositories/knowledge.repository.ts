import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import {
    agentKnowledgeChunks,
    agentKnowledgeDocs,
    agentKnowledgeSources,
    agentKnowledgeSyncEvents,
    type AgentKnowledgeChunkRow,
    type AgentKnowledgeDocRow,
    type AgentKnowledgeSourceRow,
} from '@/config/drizzle/schema';

export type KnowledgeSourceInput = Omit<typeof agentKnowledgeSources.$inferInsert, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'error' | 'lastSyncAt'>;
export type KnowledgeSourcePatch = Partial<Pick<AgentKnowledgeSourceRow, 'name' | 'config' | 'enabled' | 'live' | 'intervalHours' | 'status' | 'error' | 'lastSyncAt'>>;
export interface ChunkInput {
    ord: number;
    text: string;
    title: string;
}
export interface DocInput {
    uri: string;
    title: string;
    url: string | null;
    body: string;
    hash: string;
    /** Set when the page is created; later updates keep the original author. */
    author?: string | null;
}

/** A page of the notes list, without its whole text: enough to show a row. */
export interface NoteDocSummary {
    id: string;
    title: string;
    author: string | null;
    updatedAt: Date;
    chars: number;
    /** The start of the text, uncollapsed whitespace (the service folds it). */
    preview: string;
}

/** Rows per insert: a Postgres statement takes at most 65535 parameters. */
const BATCH = 500;

/** `%` and `_` are wildcards in `ilike`: a search for them means the literal character. */
const likeTerm = (query: string): string => `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

@Injectable()
export class KnowledgeRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    // ------------------------------------------------------------------ sources
    async listSources(): Promise<AgentKnowledgeSourceRow[]> {
        return await this.db.select().from(agentKnowledgeSources).orderBy(desc(agentKnowledgeSources.createdAt));
    }

    async enabledSourcesInScopes(scopes: readonly string[]): Promise<AgentKnowledgeSourceRow[]> {
        if (!scopes.length) return [];
        return await this.db
            .select()
            .from(agentKnowledgeSources)
            .where(and(eq(agentKnowledgeSources.enabled, true), inArray(agentKnowledgeSources.scope, [...scopes])));
    }

    async findSourceByName(scope: string, name: string, kind: string): Promise<AgentKnowledgeSourceRow | null> {
        const [row] = await this.db
            .select()
            .from(agentKnowledgeSources)
            .where(and(eq(agentKnowledgeSources.scope, scope), eq(agentKnowledgeSources.name, name), eq(agentKnowledgeSources.kind, kind)))
            .orderBy(agentKnowledgeSources.createdAt)
            .limit(1);
        return row ?? null;
    }

    async findSource(id: string): Promise<AgentKnowledgeSourceRow | null> {
        const [row] = await this.db.select().from(agentKnowledgeSources).where(eq(agentKnowledgeSources.id, id));
        return row ?? null;
    }

    async createSource(input: KnowledgeSourceInput): Promise<AgentKnowledgeSourceRow> {
        const [row] = await this.db.insert(agentKnowledgeSources).values(input).returning();
        return row;
    }

    async updateSource(id: string, patch: KnowledgeSourcePatch): Promise<AgentKnowledgeSourceRow | null> {
        const [row] = await this.db
            .update(agentKnowledgeSources)
            .set({ ...patch, updatedAt: new Date() })
            .where(eq(agentKnowledgeSources.id, id))
            .returning();
        return row ?? null;
    }

    /** Compare-and-set: only one caller moves a source into `syncing`. */
    async claimSync(id: string): Promise<AgentKnowledgeSourceRow | null> {
        const [row] = await this.db
            .update(agentKnowledgeSources)
            .set({ status: 'syncing', error: null, updatedAt: new Date() })
            .where(and(eq(agentKnowledgeSources.id, id), sql`${agentKnowledgeSources.status} <> 'syncing'`))
            .returning();
        return row ?? null;
    }

    /** Sources a crash left in `syncing`: back to idle so the scheduler picks them up again. */
    async resetStuck(): Promise<number> {
        const rows = await this.db
            .update(agentKnowledgeSources)
            .set({ status: 'idle', error: null, updatedAt: new Date() })
            .where(eq(agentKnowledgeSources.status, 'syncing'))
            .returning({ id: agentKnowledgeSources.id });
        return rows.length;
    }

    async deleteSource(id: string): Promise<boolean> {
        await this.db.delete(agentKnowledgeSyncEvents).where(eq(agentKnowledgeSyncEvents.sourceId, id));
        await this.db.delete(agentKnowledgeChunks).where(eq(agentKnowledgeChunks.sourceId, id));
        await this.db.delete(agentKnowledgeDocs).where(eq(agentKnowledgeDocs.sourceId, id));
        const rows = await this.db.delete(agentKnowledgeSources).where(eq(agentKnowledgeSources.id, id)).returning({ id: agentKnowledgeSources.id });
        return rows.length > 0;
    }

    /** Docs and chunks per source, for the overview. */
    async counts(): Promise<Map<string, { docs: number; chunks: number }>> {
        const docs = await this.db.select({ sourceId: agentKnowledgeDocs.sourceId, n: count() }).from(agentKnowledgeDocs).groupBy(agentKnowledgeDocs.sourceId);
        const chunks = await this.db.select({ sourceId: agentKnowledgeChunks.sourceId, n: count() }).from(agentKnowledgeChunks).groupBy(agentKnowledgeChunks.sourceId);
        const out = new Map<string, { docs: number; chunks: number }>();
        for (const row of docs) out.set(row.sourceId, { docs: Number(row.n), chunks: 0 });
        for (const row of chunks) out.set(row.sourceId, { docs: out.get(row.sourceId)?.docs ?? 0, chunks: Number(row.n) });
        return out;
    }

    /** Record one sync attempt. Attempts older than 30 days for that source are dropped with it. */
    async recordSync(sourceId: string, status: 'ok' | 'error', error: string | null): Promise<void> {
        await this.db.insert(agentKnowledgeSyncEvents).values({ sourceId, status, error });
        await this.db
            .delete(agentKnowledgeSyncEvents)
            .where(and(eq(agentKnowledgeSyncEvents.sourceId, sourceId), sql`${agentKnowledgeSyncEvents.at} < now() - interval '30 days'`));
    }

    /** Recent sync attempts, newest first, with the source they belong to. */
    async listSyncEvents(options: { sourceId?: string; limit: number }): Promise<Array<{ id: string; sourceId: string; sourceName: string; scope: string; status: string; error: string | null; at: Date }>> {
        return await this.db
            .select({
                id: agentKnowledgeSyncEvents.id,
                sourceId: agentKnowledgeSyncEvents.sourceId,
                sourceName: agentKnowledgeSources.name,
                scope: agentKnowledgeSources.scope,
                status: agentKnowledgeSyncEvents.status,
                error: agentKnowledgeSyncEvents.error,
                at: agentKnowledgeSyncEvents.at,
            })
            .from(agentKnowledgeSyncEvents)
            .innerJoin(agentKnowledgeSources, eq(agentKnowledgeSyncEvents.sourceId, agentKnowledgeSources.id))
            .where(options.sourceId ? eq(agentKnowledgeSyncEvents.sourceId, options.sourceId) : undefined)
            .orderBy(desc(agentKnowledgeSyncEvents.at))
            .limit(options.limit);
    }

    // ------------------------------------------------------------------ docs
    async listDocs(sourceId: string, limit: number): Promise<Array<Omit<AgentKnowledgeDocRow, 'body'>>> {
        return await this.db
            .select({
                id: agentKnowledgeDocs.id,
                sourceId: agentKnowledgeDocs.sourceId,
                uri: agentKnowledgeDocs.uri,
                title: agentKnowledgeDocs.title,
                url: agentKnowledgeDocs.url,
                hash: agentKnowledgeDocs.hash,
                chars: agentKnowledgeDocs.chars,
                author: agentKnowledgeDocs.author,
                updatedAt: agentKnowledgeDocs.updatedAt,
                createdAt: agentKnowledgeDocs.createdAt,
            })
            .from(agentKnowledgeDocs)
            .where(eq(agentKnowledgeDocs.sourceId, sourceId))
            .orderBy(desc(agentKnowledgeDocs.updatedAt))
            .limit(limit);
    }

    /** Pages of a text source matching `query` (title or text, ignoring case), newest first, with the start of the text. */
    async listNoteDocs(sourceId: string, options: { query?: string; limit: number; offset: number }): Promise<NoteDocSummary[]> {
        return await this.db
            .select({
                id: agentKnowledgeDocs.id,
                title: agentKnowledgeDocs.title,
                author: agentKnowledgeDocs.author,
                updatedAt: agentKnowledgeDocs.updatedAt,
                chars: agentKnowledgeDocs.chars,
                preview: sql<string>`left(${agentKnowledgeDocs.body}, 400)`,
            })
            .from(agentKnowledgeDocs)
            .where(this.noteWhere(sourceId, options.query))
            .orderBy(desc(agentKnowledgeDocs.updatedAt))
            .limit(options.limit)
            .offset(options.offset);
    }

    /** How many pages of a text source match `query` (before the overview's window cap). */
    async countNoteDocs(sourceId: string, query?: string): Promise<number> {
        const [row] = await this.db.select({ n: count() }).from(agentKnowledgeDocs).where(this.noteWhere(sourceId, query));
        return Number(row?.n ?? 0);
    }

    private noteWhere(sourceId: string, query?: string) {
        const wanted = query?.trim();
        return and(eq(agentKnowledgeDocs.sourceId, sourceId), wanted ? or(ilike(agentKnowledgeDocs.title, likeTerm(wanted)), ilike(agentKnowledgeDocs.body, likeTerm(wanted))) : undefined);
    }

    async findDoc(id: string): Promise<AgentKnowledgeDocRow | null> {
        const [row] = await this.db.select().from(agentKnowledgeDocs).where(eq(agentKnowledgeDocs.id, id));
        return row ?? null;
    }

    /** A page of a source by its title, ignoring case. */
    async findDocByTitle(sourceId: string, title: string): Promise<AgentKnowledgeDocRow | null> {
        const [row] = await this.db
            .select()
            .from(agentKnowledgeDocs)
            .where(and(eq(agentKnowledgeDocs.sourceId, sourceId), sql`lower(${agentKnowledgeDocs.title}) = ${title.trim().toLowerCase()}`))
            .limit(1);
        return row ?? null;
    }

    async findDocByUri(sourceIds: readonly string[], uri: string): Promise<AgentKnowledgeDocRow | null> {
        if (!sourceIds.length) return null;
        const [row] = await this.db
            .select()
            .from(agentKnowledgeDocs)
            .where(and(inArray(agentKnowledgeDocs.sourceId, [...sourceIds]), eq(agentKnowledgeDocs.uri, uri)))
            .limit(1);
        return row ?? null;
    }

    /** uri -> id and hash of everything indexed for a source (to skip what did not change). */
    async docIndex(sourceId: string): Promise<Map<string, { id: string; hash: string }>> {
        const rows = await this.db
            .select({ id: agentKnowledgeDocs.id, uri: agentKnowledgeDocs.uri, hash: agentKnowledgeDocs.hash })
            .from(agentKnowledgeDocs)
            .where(eq(agentKnowledgeDocs.sourceId, sourceId));
        return new Map(rows.map((row) => [row.uri, { id: row.id, hash: row.hash }]));
    }

    /** Insert or update a page and replace its chunks. Returns the doc. */
    async upsertDoc(sourceId: string, doc: DocInput, chunks: readonly ChunkInput[]): Promise<AgentKnowledgeDocRow> {
        const now = new Date();
        const [row] = await this.db
            .insert(agentKnowledgeDocs)
            .values({ sourceId, uri: doc.uri, title: doc.title, url: doc.url, body: doc.body, hash: doc.hash, chars: doc.body.length, author: doc.author ?? null, updatedAt: now })
            .onConflictDoUpdate({
                target: [agentKnowledgeDocs.sourceId, agentKnowledgeDocs.uri],
                set: { title: doc.title, url: doc.url, body: doc.body, hash: doc.hash, chars: doc.body.length, updatedAt: now },
            })
            .returning();
        await this.db.delete(agentKnowledgeChunks).where(eq(agentKnowledgeChunks.docId, row.id));
        for (let i = 0; i < chunks.length; i += BATCH) {
            await this.db.insert(agentKnowledgeChunks).values(chunks.slice(i, i + BATCH).map((chunk) => ({ docId: row.id, sourceId, ord: chunk.ord, text: chunk.text, title: chunk.title })));
        }
        return row;
    }

    async deleteDocs(ids: readonly string[]): Promise<void> {
        for (let i = 0; i < ids.length; i += BATCH) {
            const part = ids.slice(i, i + BATCH);
            await this.db.delete(agentKnowledgeChunks).where(inArray(agentKnowledgeChunks.docId, part));
            await this.db.delete(agentKnowledgeDocs).where(inArray(agentKnowledgeDocs.id, part));
        }
    }

    async deleteDoc(id: string): Promise<boolean> {
        await this.db.delete(agentKnowledgeChunks).where(eq(agentKnowledgeChunks.docId, id));
        const rows = await this.db.delete(agentKnowledgeDocs).where(eq(agentKnowledgeDocs.id, id)).returning({ id: agentKnowledgeDocs.id });
        return rows.length > 0;
    }

    // ------------------------------------------------------------------ chunks
    /** The newest chunks of these sources: what a search scores. */
    async recentChunks(sourceIds: readonly string[], limit: number): Promise<AgentKnowledgeChunkRow[]> {
        if (!sourceIds.length) return [];
        return await this.db
            .select()
            .from(agentKnowledgeChunks)
            .where(inArray(agentKnowledgeChunks.sourceId, [...sourceIds]))
            .orderBy(desc(agentKnowledgeChunks.createdAt))
            .limit(limit);
    }

    /** uri, url and title of the docs behind a set of chunks. */
    async docsByIds(ids: readonly string[]): Promise<Array<{ id: string; sourceId: string; uri: string; title: string; url: string | null }>> {
        if (!ids.length) return [];
        return await this.db
            .select({ id: agentKnowledgeDocs.id, sourceId: agentKnowledgeDocs.sourceId, uri: agentKnowledgeDocs.uri, title: agentKnowledgeDocs.title, url: agentKnowledgeDocs.url })
            .from(agentKnowledgeDocs)
            .where(inArray(agentKnowledgeDocs.id, [...ids]));
    }
}
