import { createHash } from 'node:crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { KnowledgeDocument, KnowledgeSourceSettings } from '@agent-platform/plugin-sdk';
import type { AgentKnowledgeSourceRow } from '@/config/drizzle/schema';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { KnowledgeRepository } from '../repositories/knowledge.repository';
import { chunkDocument, MAX_DOC_CHARS } from '../utils/chunker';
import { isDue } from '../utils/schedule';
import { safeFetch } from '../utils/safe-fetch';
import { crawlWeb } from '../utils/web-crawler';
import { parseWebConfig } from '../utils/web-source';
import { KnowledgePluginsService } from './knowledge-plugins.service';

/** Most documents taken from one plugin sync. */
export const MAX_DOCS_PER_SYNC = 5000;
const TICK_MS = 5 * 60_000;
/** A source "syncing" for longer than this with nothing running it here is stuck. */
const STUCK_MS = 2 * 3_600_000;

interface IncomingDoc {
    uri: string;
    title: string;
    url: string | null;
    body: string;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const httpUrl = (value: string | undefined): string | null => (value && /^https?:\/\//i.test(value) && value.length <= 2000 ? value : null);

/** Turns whatever a plugin yielded into documents, dropping malformed ones. */
export function toIncoming(doc: KnowledgeDocument): IncomingDoc | null {
    if (!doc || typeof doc.uri !== 'string' || !doc.uri.trim() || doc.uri.length > 2000 || typeof doc.body !== 'string') return null;
    const title = (typeof doc.title === 'string' && doc.title.trim() ? doc.title : doc.uri).trim().slice(0, 200);
    return { uri: doc.uri.trim(), title, url: httpUrl(doc.url), body: doc.body.slice(0, MAX_DOC_CHARS) };
}

/** Indexes sources, now or on a schedule. One source at a time from the scheduler; a source never syncs twice at once. */
@Injectable()
export class KnowledgeSyncService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(KnowledgeSyncService.name);
    private timer?: ReturnType<typeof setInterval>;
    private ticking = false;
    private readonly running = new Set<string>();

    constructor(
        private readonly repo: KnowledgeRepository,
        private readonly plugins: KnowledgePluginsService,
    ) {}

    onModuleInit(): void {
        void this.repo
            .resetStuck()
            .then((n) => n && this.logger.warn(`${n} knowledge source(s) were left syncing by a restart and were reset`))
            .catch((error) => this.logger.error(`Could not reset syncing sources: ${sanitizeError(error)}`));
        this.timer = setInterval(() => void this.tick(), TICK_MS);
        this.timer.unref?.();
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    /** Syncs every source whose interval elapsed, one after the other. */
    async tick(now = Date.now()): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            const sources = await this.repo.listSources();
            for (const source of sources) {
                if (source.status === 'syncing' && !this.running.has(source.id) && now - source.updatedAt.getTime() > STUCK_MS) {
                    await this.repo.updateSource(source.id, { status: 'error', error: 'The previous sync never finished' });
                    continue;
                }
                if (!isDue(source, now)) continue;
                try {
                    await this.syncSource(source.id);
                } catch (error) {
                    this.logger.warn(`Sync of knowledge source ${source.name} failed: ${sanitizeError(error)}`);
                }
            }
        } catch (error) {
            this.logger.error(`Knowledge scheduler tick failed: ${sanitizeError(error)}`);
        } finally {
            this.ticking = false;
        }
    }

    /** Index a source now. Returns the source as it is afterwards (already syncing: unchanged). Never throws for sync errors. */
    async syncSource(id: string): Promise<AgentKnowledgeSourceRow> {
        const existing = await this.repo.findSource(id);
        if (!existing) throw new NotFoundException('Unknown knowledge source');
        if (existing.kind === 'text') return existing;
        const claimed = await this.repo.claimSync(id);
        if (!claimed) return existing;
        this.running.add(id);
        try {
            if (claimed.kind === 'web') await this.indexWeb(claimed);
            else if (claimed.live) await this.checkLive(claimed);
            else await this.indexPlugin(claimed);
            await this.noteSync(id, 'ok', null);
            return (await this.repo.updateSource(id, { status: 'idle', error: null, lastSyncAt: new Date() })) ?? claimed;
        } catch (error) {
            const message = sanitizeError(error).slice(0, 500);
            this.logger.warn(`Knowledge source "${claimed.name}" failed: ${message}`);
            await this.noteSync(id, 'error', message);
            return (await this.repo.updateSource(id, { status: 'error', error: message })) ?? claimed;
        } finally {
            this.running.delete(id);
        }
    }

    /** History is a convenience: a failure to record one must never change the sync's outcome. */
    private async noteSync(sourceId: string, status: 'ok' | 'error', error: string | null): Promise<void> {
        await this.repo.recordSync(sourceId, status, error).catch((failure) => this.logger.debug(`Could not record a sync attempt: ${sanitizeError(failure)}`));
    }

    // ------------------------------------------------------------------ kinds
    private async indexWeb(source: AgentKnowledgeSourceRow): Promise<void> {
        const config = parseWebConfig(source.config);
        const crawl = await crawlWeb(config, (url, accept) => safeFetch(url, accept ? { accept } : {}));
        if (!crawl.pages.length) throw new Error(crawl.failures[0] ? `No page could be read: ${crawl.failures[0].url}: ${crawl.failures[0].error}` : 'No page with any text was found');
        // A page that failed this time keeps its old copy rather than vanishing from the index.
        await this.apply(source, crawl.pages.map((page) => ({ ...page, url: page.uri })), crawl.failures.map((failure) => failure.url));
    }

    private async indexPlugin(source: AgentKnowledgeSourceRow): Promise<void> {
        if (!source.plugin) throw new Error('The source has no plugin');
        const settings = source.config as KnowledgeSourceSettings;
        const { plugin, ctx } = await this.plugins.useReady(source.plugin, settings);
        if (!plugin.sync) throw new Error('This plugin cannot index: use it in live mode');
        const result = plugin.sync(ctx, settings, {});
        const docs: IncomingDoc[] = [];
        const take = (doc: KnowledgeDocument) => {
            const incoming = toIncoming(doc);
            if (incoming) docs.push(incoming);
        };
        if (Symbol.asyncIterator in (result as object)) {
            for await (const doc of result as AsyncIterable<KnowledgeDocument>) {
                take(doc);
                if (docs.length >= MAX_DOCS_PER_SYNC) break;
            }
        } else {
            for (const doc of (await (result as Promise<KnowledgeDocument[]>)).slice(0, MAX_DOCS_PER_SYNC)) take(doc);
        }
        await this.apply(source, docs, []);
    }

    private async checkLive(source: AgentKnowledgeSourceRow): Promise<void> {
        if (!source.plugin) throw new Error('The source has no plugin');
        await this.plugins.useReady(source.plugin, source.config as KnowledgeSourceSettings);
    }

    // ------------------------------------------------------------------ the shared part
    /** Upsert by uri (skipping unchanged pages), then delete pages that disappeared, except those in `keep`. */
    private async apply(source: AgentKnowledgeSourceRow, incoming: readonly IncomingDoc[], keepUris: readonly string[]): Promise<void> {
        const known = await this.repo.docIndex(source.id);
        if (!incoming.length && known.size) throw new Error('The source returned no pages; the existing copy was kept');
        const seen = new Set<string>(keepUris);
        const done = new Set<string>();
        for (const doc of incoming) {
            if (done.has(doc.uri)) continue; // the same uri twice in one sync
            done.add(doc.uri);
            seen.add(doc.uri);
            const hash = sha(`${doc.title}\n${doc.url ?? ''}\n${doc.body}`);
            if (known.get(doc.uri)?.hash === hash) continue;
            const chunks = chunkDocument(doc.title, doc.body);
            await this.repo.upsertDoc(source.id, { uri: doc.uri, title: doc.title, url: doc.url, body: doc.body, hash }, chunks);
        }
        const gone = [...known.entries()].filter(([uri]) => !seen.has(uri)).map(([, value]) => value.id);
        if (gone.length) await this.repo.deleteDocs(gone);
    }
}
