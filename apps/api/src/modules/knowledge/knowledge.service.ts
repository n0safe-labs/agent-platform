import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { KnowledgeSourceSettings } from '@agent-platform/plugin-sdk';
import type { AgentKnowledgeSourceRow } from '@/config/drizzle/schema';
import { rank } from '../agent-jobs/utils/retrieval';
import { AgentMemoriesRepository } from '../agent-jobs/repositories/agent-memories.repository';
import { KnowledgeRepository } from './repositories/knowledge.repository';
import { KnowledgePluginsService, withTimeout } from './services/knowledge-plugins.service';
import { createHash, randomUUID } from 'node:crypto';
import { chunkDocument } from './utils/chunker';
import { planWrite, PERSON_AUTHOR, PROJECT_NOTES_NAME, TEAM_KNOWLEDGE_NAME, MAX_NOTE_TITLE, type WriteMode } from './utils/notes';
import { makeSnippet, mergeHits, MAX_SNIPPET, type KnowledgeHitView } from './utils/hits';

export type { KnowledgeHitView } from './utils/hits';

/** Chunks loaded per search (the newest); keeps a search cheap however large the index grows. */
export const MAX_CANDIDATE_CHUNKS = 4000;
const LIVE_TIMEOUT_MS = 8000;
export const DEFAULT_READ_CHARS = 12_000;
export const MAX_READ_CHARS = 40_000;

export interface KnowledgeReadResult {
    title: string;
    url: string | null;
    body: string;
    truncated: boolean;
    sourceName: string;
}

export interface NotesPageSummaryView {
    id: string;
    title: string;
    author: string | null;
    updatedAt: string;
    chars: number;
    preview: string;
}

export interface NotesOverviewView {
    source: { id: string; name: string; scope: string };
    pages: NotesPageSummaryView[];
    /** Matching pages in all (before the {@link NOTES_PAGE_LIMIT} window). */
    total: number;
}

export interface NotesPageView {
    id: string;
    title: string;
    body: string;
    author: string | null;
    updatedAt: string;
}

/** The overview never reads past this many pages, however far it is paged (search narrows before this window). */
const NOTES_PAGE_LIMIT = 200;
const NOTES_PREVIEW_CHARS = 240;

const previewOf = (body: string): string => body.replace(/\s+/g, ' ').trim().slice(0, NOTES_PREVIEW_CHARS);

/**
 * What agents (and the dashboard) ask of the knowledge bases: search across the sources visible in some scopes, and read a
 * page in full. Everything returned is untrusted text.
 */
@Injectable()
export class KnowledgeService {
    private readonly logger = new Logger(KnowledgeService.name);

    constructor(
        private readonly repo: KnowledgeRepository,
        private readonly plugins: KnowledgePluginsService,
        private readonly memories: AgentMemoriesRepository,
    ) {}

    /** The scopes a job may see: the whole organisation and its own project. */
    scopesFor(job: { sourcePlugin: string; sourceScope?: string | null; repositoryFullName: string }): string[] {
        return ['global', `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`];
    }

    // ------------------------------------------------------------------ notes agents write
    private readonly provisioning = new Map<string, Promise<AgentKnowledgeSourceRow>>();

    private ensureText(scope: string, name: string): Promise<AgentKnowledgeSourceRow> {
        const key = `${scope}\u0000${name}`;
        const running = this.provisioning.get(key);
        if (running) return running;
        const task = (async () => {
            const existing = await this.repo.findSourceByName(scope, name, 'text');
            if (existing) return existing;
            return await this.repo.createSource({ scope, name, kind: 'text', plugin: null, config: {}, enabled: true, live: false, intervalHours: 0 });
        })().finally(() => this.provisioning.delete(key));
        this.provisioning.set(key, task);
        return task;
    }

    /** The project's "Project notes" text source, created the first time it is needed (idempotent). `scope` is `<platform>:<project>`. */
    ensureProjectNotes(scope: string): Promise<AgentKnowledgeSourceRow> {
        return this.ensureText(scope, PROJECT_NOTES_NAME);
    }

    /** The organisation's "Team knowledge" text source (global), created at first use. */
    ensureTeamKnowledge(): Promise<AgentKnowledgeSourceRow> {
        return this.ensureText('global', TEAM_KNOWLEDGE_NAME);
    }

    /** Sources the scopes can see, with their newest pages (without bodies). */
    async listForScopes(scopes: string[], options: { sourceId?: string; recent?: number } = {}) {
        const sources = (await this.repo.enabledSourcesInScopes(scopes)).filter((source) => !options.sourceId || source.id === options.sourceId);
        return await Promise.all(sources.map(async (source) => ({ source, pages: source.live ? [] : await this.repo.listDocs(source.id, options.recent ?? 8) })));
    }

    /** A source visible in these scopes, by id or by name (ignoring case). */
    async findVisibleSource(scopes: string[], ref: string): Promise<AgentKnowledgeSourceRow | null> {
        const wanted = ref.trim().toLowerCase();
        return (await this.repo.enabledSourcesInScopes(scopes)).find((source) => source.id === ref.trim() || source.name.toLowerCase() === wanted) ?? null;
    }

    /** A page of a text source by id, uri or title. */
    async findPage(source: AgentKnowledgeSourceRow, ref: string) {
        const wanted = ref.trim();
        if (!wanted) return null;
        if (/^[0-9a-f-]{36}$/i.test(wanted)) {
            const byId = await this.repo.findDoc(wanted);
            if (byId && byId.sourceId === source.id) return byId;
        }
        return (await this.repo.findDocByUri([source.id], wanted)) ?? (await this.repo.findDocByTitle(source.id, wanted));
    }

    /** Apply a write by an agent to a text source, under the authorship rules of {@link planWrite}. */
    async writePage(input: { jobId: string; author?: string; source: AgentKnowledgeSourceRow; mode: WriteMode; title?: string; body: string; page?: string }): Promise<{ ok: true; id: string; title: string; action: string; asNote: boolean } | { ok: false; reason: string }> {
        if (input.source.kind !== 'text') return { ok: false, reason: `“${input.source.name}” is not a notes source: only text sources can be written to` };
        const lookup = input.page?.trim() || (input.mode === 'create' ? '' : (input.title ?? ''));
        const found = input.mode === 'create' ? await this.repo.findDocByTitle(input.source.id, input.title ?? '') : lookup ? await this.findPage(input.source, lookup) : null;
        const plan = planWrite({ mode: input.mode, jobId: input.jobId, ...(input.author !== undefined ? { author: input.author } : {}), ...(input.title !== undefined ? { title: input.title } : {}), body: input.body, existing: found ? { title: found.title, body: found.body, author: found.author } : null });
        if (!plan.ok) return plan;
        const hash = createHash('sha256').update(`${plan.title}\n${plan.body}`).digest('hex');
        const row = await this.repo.upsertDoc(input.source.id, { uri: found?.uri ?? `text:${randomUUID()}`, title: plan.title, url: found?.url ?? null, body: plan.body, hash, author: plan.author }, chunkDocument(plan.title, plan.body));
        return { ok: true, id: row.id, title: row.title, action: input.mode === 'create' ? 'created' : input.mode === 'replace' ? 'replaced' : plan.asNote ? 'added an Agent note to' : 'appended to', asNote: plan.asNote };
    }

    // ------------------------------------------------------------------ project notes, written by people

    private async notesSource(scope: string): Promise<AgentKnowledgeSourceRow> {
        if (scope.trim() === 'global') throw new BadRequestException('Project notes belong to a project; the organisation-wide notes are “Team knowledge”');
        return await this.ensureProjectNotes(scope);
    }

    /** The "Project notes" source of a scope and its pages, newest first, each with a short plain-text preview. */
    async notesOverview(input: { scope: string; query?: string; limit: number; offset: number }): Promise<NotesOverviewView> {
        const source = await this.notesSource(input.scope);
        const query = input.query?.trim() ?? '';
        const offset = Math.max(0, Math.min(Math.floor(input.offset) || 0, NOTES_PAGE_LIMIT));
        // Never read past the cap, however the caller pages.
        const limit = Math.max(0, Math.min(Math.floor(input.limit) || 1, NOTES_PAGE_LIMIT - offset));
        const [total, docs] = await Promise.all([
            this.repo.countNoteDocs(source.id, query),
            limit ? this.repo.listNoteDocs(source.id, { query, limit, offset }) : Promise.resolve([]),
        ]);
        return {
            source: { id: source.id, name: source.name, scope: source.scope },
            pages: docs.map((doc) => ({ id: doc.id, title: doc.title, author: doc.author ?? null, updatedAt: doc.updatedAt.toISOString(), chars: doc.chars, preview: previewOf(doc.preview) })),
            total,
        };
    }

    /** Rename one page of the scope's project notes, refusing a title another page already uses (ignoring case). */
    async notesRename(input: { scope: string; id: string; title: string }): Promise<NotesPageSummaryView> {
        const source = await this.notesSource(input.scope);
        const doc = await this.repo.findDoc(input.id);
        if (!doc || doc.sourceId !== source.id) throw new NotFoundException('Unknown project note');
        const title = input.title.trim().replace(/\s+/g, ' ');
        if (!title) throw new BadRequestException('title is required');
        if (title.length > MAX_NOTE_TITLE) throw new BadRequestException(`title is longer than ${MAX_NOTE_TITLE} characters`);
        if (title !== doc.title) {
            const clash = await this.repo.findDocByTitle(source.id, title);
            if (clash && clash.id !== doc.id) throw new BadRequestException(`a page titled "${clash.title}" already exists`);
            const hash = createHash('sha256').update(`${title}\n${doc.body}`).digest('hex');
            // Rewrite the page so its chunks carry the new title (a search hit shows the title it matched).
            const row = await this.repo.upsertDoc(source.id, { uri: doc.uri, title, url: doc.url, body: doc.body, hash }, chunkDocument(title, doc.body));
            return { id: row.id, title: row.title, author: row.author ?? null, updatedAt: row.updatedAt.toISOString(), chars: row.chars, preview: previewOf(row.body) };
        }
        return { id: doc.id, title: doc.title, author: doc.author ?? null, updatedAt: doc.updatedAt.toISOString(), chars: doc.chars, preview: previewOf(doc.body) };
    }

    /** One page of the scope's project notes, with its full text (to edit it). */
    async notesPage(input: { scope: string; id: string }): Promise<NotesPageView | null> {
        const source = await this.notesSource(input.scope);
        const doc = await this.repo.findDoc(input.id);
        return doc && doc.sourceId === source.id ? { id: doc.id, title: doc.title, body: doc.body, author: doc.author ?? null, updatedAt: doc.updatedAt.toISOString() } : null;
    }

    /** Write a page of the scope's project notes as a person (create it, append a note to one, or replace one whole). */
    async notesWrite(input: { scope: string; mode: WriteMode; title?: string; body: string; page?: string; actor: string }): Promise<{ docId: string; title: string; action: string }> {
        const source = await this.notesSource(input.scope);
        const result = await this.writePage({
            // A person, not an agent job: planWrite records them as `user` and lets them edit any page of the notes.
            jobId: input.actor,
            author: PERSON_AUTHOR,
            source,
            mode: input.mode,
            ...(input.title !== undefined ? { title: input.title } : {}),
            body: input.body,
            ...(input.page !== undefined ? { page: input.page } : {}),
        });
        if (!result.ok) throw new BadRequestException(result.reason);
        return { docId: result.id, title: result.title, action: result.action };
    }

    /** Delete one page of the scope's project notes (and refuse a page of any other source). */
    async notesRemove(input: { scope: string; id: string }): Promise<boolean> {
        const source = await this.notesSource(input.scope);
        const doc = await this.repo.findDoc(input.id);
        if (!doc || doc.sourceId !== source.id) throw new NotFoundException('Unknown project note');
        return await this.repo.deleteDoc(doc.id);
    }

    /**
     * Write a memory into a project's notes, with where it came from, and remember that it was promoted. Refuses an unknown
     * memory, the organisation scope (notes belong to a project), and a memory promoted once already.
     */
    async promoteMemory(input: { memoryId: string; scope: string; actor: string }): Promise<{ memoryId: string; docId: string; title: string; scope: string }> {
        const memory = await this.memories.find(input.memoryId);
        if (!memory) throw new NotFoundException('Unknown memory');
        if (input.scope.trim() === 'global') throw new BadRequestException('Project notes belong to a project: choose one of your projects');
        if (memory.promotedDocId) throw new BadRequestException('This memory was already promoted to a project note');
        const source = await this.notesSource(input.scope);
        const result = await this.writePage({
            jobId: input.actor,
            author: PERSON_AUTHOR,
            source,
            mode: 'create',
            title: memory.title.slice(0, MAX_NOTE_TITLE),
            body: `> Promoted from memory \`${memory.id}\` (${memory.kind}, scope \`${memory.scope}\`, by ${memory.author}).\n\n${memory.body}`,
        });
        if (!result.ok) throw new BadRequestException(result.reason);
        await this.memories.update(memory.id, { promotedDocId: result.id });
        return { memoryId: memory.id, docId: result.id, title: result.title, scope: input.scope };
    }

    async search(input: { scopes: string[]; query: string; limit: number; sourceIds?: readonly string[]; kinds?: readonly string[] }): Promise<KnowledgeHitView[]> {
        const limit = Math.max(1, Math.min(50, Math.floor(input.limit) || 1));
        const query = input.query.trim();
        if (!query) return [];
        const sources = (await this.repo.enabledSourcesInScopes(input.scopes)).filter(
            (source) => (!input.sourceIds?.length || input.sourceIds.includes(source.id)) && (!input.kinds?.length || input.kinds.includes(source.kind)),
        );
        const indexed = sources.filter((source) => !source.live);
        const live = sources.filter((source) => source.live && source.kind === 'plugin' && source.plugin);
        const groups = await Promise.all([this.searchIndex(indexed, query, limit), ...live.map((source) => this.searchLive(source, query, limit))]);
        return mergeHits(groups, limit);
    }

    async read(input: { scopes: string[]; uri?: string; docId?: string; sourceId?: string; maxChars?: number }): Promise<KnowledgeReadResult | null> {
        const maxChars = Math.max(1, Math.min(MAX_READ_CHARS, Math.floor(input.maxChars ?? DEFAULT_READ_CHARS)));
        const sources = (await this.repo.enabledSourcesInScopes(input.scopes)).filter((source) => !input.sourceId || source.id === input.sourceId);
        if (!sources.length) return null;
        const byId = new Map(sources.map((source) => [source.id, source]));
        const cut = (title: string, url: string | null, body: string, sourceName: string): KnowledgeReadResult => ({ title, url, body: body.slice(0, maxChars), truncated: body.length > maxChars, sourceName });

        if (input.docId) {
            const doc = await this.repo.findDoc(input.docId);
            const source = doc ? byId.get(doc.sourceId) : undefined;
            return doc && source ? cut(doc.title, doc.url, doc.body, source.name) : null;
        }
        if (!input.uri) return null;
        const indexed = await this.repo.findDocByUri(
            sources.filter((source) => !source.live).map((source) => source.id),
            input.uri,
        );
        const owner = indexed ? byId.get(indexed.sourceId) : undefined;
        if (indexed && owner) return cut(indexed.title, indexed.url, indexed.body, owner.name);

        for (const source of sources.filter((entry) => entry.live && entry.plugin)) {
            try {
                const { plugin, ctx } = await this.plugins.use(source.plugin as string);
                if (!plugin.read) continue;
                const doc = await withTimeout(plugin.read(ctx, source.config as KnowledgeSourceSettings, input.uri), LIVE_TIMEOUT_MS, 'The plugin read');
                if (doc && typeof doc.body === 'string') return cut(String(doc.title ?? input.uri).slice(0, 200), doc.url ?? null, doc.body, source.name);
            } catch (error) {
                this.logger.debug(`Live read from "${source.name}" failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return null;
    }

    private async searchIndex(sources: AgentKnowledgeSourceRow[], query: string, limit: number): Promise<KnowledgeHitView[]> {
        if (!sources.length) return [];
        const names = new Map(sources.map((source) => [source.id, source.name]));
        const chunks = await this.repo.recentChunks([...names.keys()], MAX_CANDIDATE_CHUNKS);
        if (!chunks.length) return [];
        const ranked = rank(
            query,
            chunks.map((chunk) => ({ id: chunk.id, title: chunk.title, body: chunk.text, chunk })),
            { limit: limit * 4 },
        );
        if (!ranked.length) return [];
        const docs = new Map((await this.repo.docsByIds([...new Set(ranked.map((entry) => entry.doc.chunk.docId))])).map((doc) => [doc.id, doc]));
        const hits: KnowledgeHitView[] = [];
        for (const { doc, score } of ranked) {
            const page = docs.get(doc.chunk.docId);
            if (!page) continue; // deleted while we were searching
            hits.push({
                sourceId: page.sourceId,
                sourceName: names.get(page.sourceId) ?? '',
                uri: page.uri,
                title: doc.chunk.title,
                url: page.url,
                snippet: makeSnippet(doc.chunk.text, query),
                score,
            });
        }
        return hits;
    }

    private async searchLive(source: AgentKnowledgeSourceRow, query: string, limit: number): Promise<KnowledgeHitView[]> {
        try {
            const { plugin, ctx } = await this.plugins.use(source.plugin as string);
            if (!plugin.search) return [];
            const found = await withTimeout(plugin.search(ctx, source.config as KnowledgeSourceSettings, query, { limit }), LIVE_TIMEOUT_MS, 'The plugin search');
            return (Array.isArray(found) ? found : []).slice(0, limit).flatMap((hit) =>
                hit && typeof hit.uri === 'string' && hit.uri
                    ? [
                          {
                              sourceId: source.id,
                              sourceName: source.name,
                              uri: hit.uri,
                              title: String(hit.title ?? hit.uri).slice(0, 200),
                              url: typeof hit.url === 'string' && /^https?:\/\//i.test(hit.url) ? hit.url : null,
                              snippet: String(hit.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET),
                              score: typeof hit.score === 'number' && Number.isFinite(hit.score) ? hit.score : 0,
                          },
                      ]
                    : [],
            );
        } catch (error) {
            this.logger.debug(`Live search in "${source.name}" failed: ${error instanceof Error ? error.message : String(error)}`);
            return [];
        }
    }
}
