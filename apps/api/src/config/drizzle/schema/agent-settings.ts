import { index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Platform-wide settings set from the dashboard (see the settings registry). `scope` is `global` or `<platform>:<project>`.
 * A key without a row falls back to the environment variable, then to the registry default. Secrets are never stored here.
 */
export const agentPlatformSettings = pgTable(
    'agent_platform_settings',
    {
        key: text('key').notNull(),
        scope: text('scope').notNull().default('global'),
        value: jsonb('value').$type<string | number | boolean | string[]>().notNull(),
        updatedBy: text('updated_by'),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({ pk: primaryKey({ columns: [table.key, table.scope] }) }),
);

/** Every change to a setting, newest first in the dashboard. `old`/`new` are null when there was no stored value. */
export const agentSettingsAudit = pgTable(
    'agent_settings_audit',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        key: text('key').notNull(),
        scope: text('scope').notNull(),
        old: jsonb('old').$type<string | number | boolean | string[] | null>(),
        new: jsonb('new').$type<string | number | boolean | string[] | null>(),
        actor: text('actor').notNull(),
        at: timestamp('at').notNull().defaultNow(),
    },
    (table) => ({ atIdx: index('agent_settings_audit_at_idx').on(table.at) }),
);

export type AgentPlatformSettingRow = typeof agentPlatformSettings.$inferSelect;
export type AgentSettingsAuditRow = typeof agentSettingsAudit.$inferSelect;
