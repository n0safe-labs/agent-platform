import { pgTable, uuid, text, timestamp, integer, boolean, jsonb, unique, index } from 'drizzle-orm/pg-core';

/**
 * External knowledge agents can search. A source is a set of pages written by hand (`text`), a website (`web`) or whatever a
 * knowledge plugin connects (`plugin`). `scope` is `global` or `<platform>:<project>`. Plugin sources in `live` mode keep no copy.
 * Deleting a source deletes its docs and chunks in code (no foreign keys).
 */
export const agentKnowledgeSources = pgTable(
    'agent_knowledge_sources',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        scope: text('scope').notNull().default('global'),
        name: text('name').notNull(),
        /** text | web | plugin */
        kind: text('kind').notNull(),
        plugin: text('plugin'),
        config: jsonb('config').$type<Record<string, string | number | boolean | string[]>>().notNull().default({}),
        enabled: boolean('enabled').notNull().default(true),
        live: boolean('live').notNull().default(false),
        /** idle | syncing | error */
        status: text('status').notNull().default('idle'),
        error: text('error'),
        intervalHours: integer('interval_hours').notNull().default(24),
        lastSyncAt: timestamp('last_sync_at'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({ scopeIdx: index('agent_knowledge_sources_scope_idx').on(table.scope) }),
);

/** One page of a source. The full text is kept so a page can be read whole; search runs on the chunks. */
export const agentKnowledgeDocs = pgTable(
    'agent_knowledge_docs',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        sourceId: uuid('source_id').notNull(),
        uri: text('uri').notNull(),
        title: text('title').notNull(),
        url: text('url'),
        body: text('body').notNull(),
        /** Content hash, to skip a page that did not change. */
        hash: text('hash').notNull(),
        chars: integer('chars').notNull().default(0),
        /** Who wrote the page: `agent:<jobId>`, `user`, or null for pages that predate authorship (and synced ones). */
        author: text('author'),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
        createdAt: timestamp('created_at').notNull().defaultNow(),
    },
    (table) => ({ uniqueUri: unique('agent_knowledge_docs_source_uri_unique').on(table.sourceId, table.uri) }),
);

/** One attempt to sync a source: shown as its history, so a failing source is not just one error message. */
export const agentKnowledgeSyncEvents = pgTable(
    'agent_knowledge_sync_events',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        sourceId: uuid('source_id').notNull(),
        /** ok | error */
        status: text('status').notNull(),
        error: text('error'),
        at: timestamp('at').notNull().defaultNow(),
    },
    (table) => ({ sourceAtIdx: index('agent_knowledge_sync_events_source_at_idx').on(table.sourceId, table.at) }),
);

export const agentKnowledgeChunks = pgTable(
    'agent_knowledge_chunks',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        docId: uuid('doc_id').notNull(),
        sourceId: uuid('source_id').notNull(),
        ord: integer('ord').notNull(),
        text: text('text').notNull(),
        /** The page title plus the heading trail of this chunk. */
        title: text('title').notNull(),
        createdAt: timestamp('created_at').notNull().defaultNow(),
    },
    (table) => ({
        sourceIdx: index('agent_knowledge_chunks_source_idx').on(table.sourceId),
        docIdx: index('agent_knowledge_chunks_doc_idx').on(table.docId),
    }),
);

export type AgentKnowledgeSourceRow = typeof agentKnowledgeSources.$inferSelect;
export type AgentKnowledgeDocRow = typeof agentKnowledgeDocs.$inferSelect;
export type AgentKnowledgeChunkRow = typeof agentKnowledgeChunks.$inferSelect;
export type AgentKnowledgeSyncEventRow = typeof agentKnowledgeSyncEvents.$inferSelect;
