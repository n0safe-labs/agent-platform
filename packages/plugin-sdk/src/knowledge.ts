import type { PluginContext } from './context';
import type { PluginManifest } from './manifest';

/** One page of an external knowledge base (a wiki page, a runbook, a ticket, a file). */
export interface KnowledgeDocument {
    /** Stable address of the page in its system: the platform replaces a document with the same uri when it changes. */
    uri: string;
    title: string;
    /** Plain text or markdown. The platform splits it into chunks, so long pages are fine. */
    body: string;
    /** Where a person can open it (shown with every answer that used it). */
    url?: string;
    /** ISO time of the last change in the source, to skip unchanged pages. */
    updatedAt?: string;
    tags?: string[];
}

export interface KnowledgeHit {
    uri: string;
    title: string;
    snippet: string;
    url?: string;
    score?: number;
}

/** The settings of one source, as the person filled in `manifest.sourceConfig`. */
export type KnowledgeSourceSettings = Readonly<Record<string, string | number | boolean | string[] | undefined>>;

export interface KnowledgeCheck {
    ready: boolean;
    detail?: string;
}

/**
 * Connects an external knowledge base (Confluence, Notion, a docs site, a runbook repository, a ticket archive).
 * Two modes, a plugin may offer either or both:
 *
 *  - index: `sync` yields every page; the platform keeps a searchable copy and re-syncs on a schedule. Best when the
 *    system has no good search or is slow.
 *  - live: `search` asks the system directly and nothing is stored. Best for huge or fast-changing sources.
 *
 * Everything returned is untrusted text: agents are told so whenever they read it.
 */
export interface KnowledgePlugin {
    readonly manifest: PluginManifest;
    check(ctx: PluginContext, source?: KnowledgeSourceSettings): Promise<KnowledgeCheck>;
    sync?(ctx: PluginContext, source: KnowledgeSourceSettings, options: { since?: string }): Promise<KnowledgeDocument[]> | AsyncIterable<KnowledgeDocument>;
    search?(ctx: PluginContext, source: KnowledgeSourceSettings, query: string, options: { limit: number }): Promise<KnowledgeHit[]>;
    /** Reads one page in full (live mode, or a page the index only has in part). */
    read?(ctx: PluginContext, source: KnowledgeSourceSettings, uri: string): Promise<KnowledgeDocument | null>;
}
