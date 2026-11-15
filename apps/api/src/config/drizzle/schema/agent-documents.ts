import { index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

/**
 * Versioned JSON documents for user-owned platform definitions: harness specs, workflows, skills, prompt versions,
 * evaluation suites and templates. Keeping them in one table means new definition kinds need no migration.
 */
export const agentDocuments = pgTable(
    'agent_documents',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        /** harness | workflow | skill | prompt | eval | template */
        kind: text('kind').notNull(),
        /** global or <platform>:<project>; a document may also be repository-scoped by the caller. */
        scope: text('scope').notNull().default('global'),
        /** Stable name within the kind and scope. */
        key: text('key').notNull(),
        version: integer('version').notNull().default(1),
        data: jsonb('data').$type<Record<string, unknown>>().notNull(),
        createdBy: text('created_by'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        kindIdx: index('agent_documents_kind_scope_idx').on(table.kind, table.scope, table.key, table.version),
        versionUnique: unique('agent_documents_version_unique').on(table.kind, table.scope, table.key, table.version),
    }),
);

export type AgentDocumentRow = typeof agentDocuments.$inferSelect;
