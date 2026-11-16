import { oc } from '@orpc/contract';
import { z } from 'zod';
import { configFieldSchema } from '../plugins';

/**
 * External knowledge bases agents can search: pages people write by hand, websites, and whatever a knowledge plugin connects
 * (a wiki, a runbook repository, a ticket archive). A source belongs to the whole organisation (`global`) or one project.
 * Routes: /knowledge/*
 */
export const knowledgeSourceKindSchema = z.enum(['text', 'web', 'plugin']);

export const knowledgeSourceSchema = z.object({
    id: z.string(),
    /** `global` or `<platform>:<project>`. */
    scope: z.string(),
    name: z.string(),
    kind: knowledgeSourceKindSchema,
    /** For `plugin` sources: the plugin id. */
    plugin: z.string().nullable(),
    /** What the person filled in (URLs, a space key...). Never holds a secret: credentials are plugin settings. */
    config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])),
    enabled: z.boolean(),
    /** Plugin sources in live mode keep no copy: they are searched on demand. */
    live: z.boolean(),
    status: z.enum(['idle', 'syncing', 'error']),
    error: z.string().nullable(),
    docCount: z.number(),
    chunkCount: z.number(),
    /** Re-sync automatically every this many hours; 0 = only by hand. */
    intervalHours: z.number(),
    lastSyncAt: z.string().nullable(),
    createdAt: z.string(),
});

export const knowledgeDocSchema = z.object({
    id: z.string(),
    sourceId: z.string(),
    uri: z.string(),
    title: z.string(),
    url: z.string().nullable(),
    chars: z.number(),
    /** `agent:<jobId>`, `user`, or null (older or synced pages). */
    author: z.string().nullable().optional(),
    updatedAt: z.string(),
});

export const knowledgeHitSchema = z.object({
    sourceId: z.string(),
    sourceName: z.string(),
    uri: z.string(),
    title: z.string(),
    url: z.string().nullable(),
    snippet: z.string(),
    score: z.number(),
});

/** A page in a project's hand-written "Project notes", as the notes tab lists it. */
export const knowledgeNotePageSchema = z.object({
    id: z.string(),
    title: z.string(),
    /** `agent:<jobId>`, `user`, or null (written before authors were recorded). */
    author: z.string().nullable(),
    updatedAt: z.string(),
    chars: z.number(),
    /** The start of the page, whitespace collapsed. */
    preview: z.string(),
});

export const knowledgeNoteSchema = z.object({
    id: z.string(),
    title: z.string(),
    body: z.string(),
    author: z.string().nullable(),
    updatedAt: z.string(),
});

export const knowledgePluginInfoSchema = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    enabled: z.boolean(),
    ready: z.boolean(),
    /** Which modes it offers. */
    modes: z.array(z.enum(['index', 'live'])),
    /** The form asked when a source of this plugin is added. */
    sourceConfig: z.array(configFieldSchema),
});

/** One attempt to sync a source, as the sources page lists them. */
export const knowledgeSyncEventSchema = z.object({
    id: z.string(),
    sourceId: z.string(),
    sourceName: z.string(),
    scope: z.string(),
    status: z.enum(['ok', 'error']),
    error: z.string().nullable(),
    at: z.string(),
});

/** How far the stored repository profile is from the repository's current HEAD. */
export const knowledgeFreshnessSchema = z.object({
    project: z.string(),
    repository: z.string().nullable(),
    status: z.enum(['fresh', 'stale', 'unknown']),
    /** The commit the profile was learned from; null when it was never recorded or could not be read. */
    learnedSha: z.string().nullable(),
    learnedAt: z.string().nullable(),
    /** Current HEAD; null when the code host could not say. */
    headSha: z.string().nullable(),
    /** Commits between the learned sha and HEAD; null when stale beyond the bounded window or HEAD is unknown. */
    commitsBehind: z.number().nullable(),
    checkedAt: z.string(),
});


const sourceInput = z.object({
    scope: z.string().trim().min(1).max(200).default('global'),
    name: z.string().trim().min(1).max(80),
    kind: knowledgeSourceKindSchema,
    plugin: z.string().max(60).optional(),
    config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).default({}),
    intervalHours: z.number().int().min(0).max(24 * 30).default(24),
    live: z.boolean().default(false),
});

export const knowledgeContract = oc.tag('Knowledge').prefix('/knowledge').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Every source, and the plugins that can add more' })
        .input(z.object({}))
        .output(z.object({ sources: z.array(knowledgeSourceSchema), plugins: z.array(knowledgePluginInfoSchema) })),
    createSource: oc
        .route({ method: 'POST', path: '/sources/create', summary: 'Add a source (and index it)' })
        .input(sourceInput)
        .output(z.object({ source: knowledgeSourceSchema })),
    updateSource: oc
        .route({ method: 'POST', path: '/sources/update', summary: 'Rename, re-configure, enable or disable a source' })
        .input(
            z.object({
                id: z.string(),
                name: z.string().trim().min(1).max(80).optional(),
                config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional(),
                intervalHours: z.number().int().min(0).max(24 * 30).optional(),
                live: z.boolean().optional(),
                enabled: z.boolean().optional(),
            }),
        )
        .output(z.object({ source: knowledgeSourceSchema })),
    removeSource: oc
        .route({ method: 'POST', path: '/sources/remove', summary: 'Delete a source and everything indexed from it' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    syncSource: oc
        .route({ method: 'POST', path: '/sources/sync', summary: 'Index a source now' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ source: knowledgeSourceSchema })),
    docs: oc
        .route({ method: 'GET', path: '/docs', summary: 'The pages of one source' })
        .input(z.object({ sourceId: z.string(), limit: z.coerce.number().int().min(1).max(500).default(100) }))
        .output(z.object({ docs: z.array(knowledgeDocSchema) })),
    addText: oc
        .route({ method: 'POST', path: '/docs/add', summary: 'Write a page into a text source' })
        .input(z.object({ sourceId: z.string(), title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(200_000) }))
        .output(z.object({ doc: knowledgeDocSchema })),
    removeDoc: oc
        .route({ method: 'POST', path: '/docs/remove', summary: 'Delete one page' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    notesOverview: oc
        .route({ method: 'GET', path: '/notes', summary: "A project's hand-written notes, newest first" })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200),
                /** Matched against the title and the text, ignoring case. */
                query: z.string().trim().max(200).optional(),
                limit: z.coerce.number().int().min(1).max(100).default(50),
                /** The overview never reads past the server's 200-page cap. */
                offset: z.coerce.number().int().min(0).max(200).default(0),
            }),
        )
        .output(z.object({ source: z.object({ id: z.string(), name: z.string(), scope: z.string() }), pages: z.array(knowledgeNotePageSchema), total: z.number() })),
    notesPage: oc
        .route({ method: 'GET', path: '/notes/page', summary: 'One note, with its full text (to edit it)' })
        .input(z.object({ scope: z.string().trim().min(1).max(200), id: z.string() }))
        .output(z.object({ page: knowledgeNoteSchema })),
    notesWrite: oc
        .route({ method: 'POST', path: '/notes/write', summary: 'Create, append to, or replace a page of the notes' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200),
                mode: z.enum(['create', 'append', 'replace']),
                title: z.string().trim().min(1).max(200).optional(),
                body: z.string().trim().min(1).max(200_000),
                /** The page to append to or replace: its title (or id). */
                page: z.string().trim().min(1).max(200).optional(),
            }),
        )
        .output(z.object({ docId: z.string(), title: z.string(), action: z.string() })),
    notesRename: oc
        .route({ method: 'POST', path: '/notes/rename', summary: 'Rename one page of the notes (refuses a title already used)' })
        .input(z.object({ scope: z.string().trim().min(1).max(200), id: z.string(), title: z.string().trim().min(1).max(200) }))
        .output(z.object({ page: knowledgeNotePageSchema })),
    notesRemove: oc
        .route({ method: 'POST', path: '/notes/remove', summary: 'Delete one page of the notes' })
        .input(z.object({ scope: z.string().trim().min(1).max(200), id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    search: oc
        .route({ method: 'POST', path: '/search', summary: 'Search the way an agent would (to try a source out)' })
        .input(
            z.object({
                query: z.string().trim().min(1).max(500),
                /** One project scope (`global` is read too). */
                scope: z.string().max(200).optional(),
                /** Several scopes at once (`global` is read too). */
                scopes: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
                /** Only these sources. */
                sourceIds: z.array(z.string()).max(200).optional(),
                /** Only sources of these kinds. */
                kinds: z.array(knowledgeSourceKindSchema).max(3).optional(),
                limit: z.number().int().min(1).max(20).default(8),
            }),
        )
        .output(z.object({ hits: z.array(knowledgeHitSchema) })),
    syncHistory: oc
        .route({ method: 'GET', path: '/sources/history', summary: 'The most recent sync attempts, newest first' })
        .input(z.object({ sourceId: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }))
        .output(z.object({ events: z.array(knowledgeSyncEventSchema) })),
    freshness: oc
        .route({ method: 'GET', path: '/freshness', summary: 'How far a project’s learned repository profile is from HEAD' })
        .input(z.object({ project: z.string().trim().min(3).max(300) }))
        .output(knowledgeFreshnessSchema),
    promoteMemory: oc
        .route({ method: 'POST', path: '/memory/promote', summary: 'Write a memory into a project’s notes and mark it promoted' })
        .input(z.object({ memoryId: z.string(), scope: z.string().trim().min(1).max(200) }))
        .output(z.object({ memoryId: z.string(), docId: z.string(), title: z.string(), scope: z.string() })),
});
