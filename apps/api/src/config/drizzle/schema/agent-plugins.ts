import { pgTable, text, timestamp, boolean, jsonb, primaryKey } from 'drizzle-orm/pg-core';

/** Operator configuration of a plugin. Secret fields are stored encrypted (AES-256-GCM), never in `values`. */
export const agentPluginConfigs = pgTable('agent_plugin_configs', {
    pluginId: text('plugin_id').primaryKey(),
    enabled: boolean('enabled').notNull().default(true),
    /** Non-secret values. */
    values: jsonb('values').$type<Record<string, string | number | boolean | string[]>>().notNull().default({}),
    /** key -> encrypted secret. */
    secretsEnc: jsonb('secrets_enc').$type<Record<string, string>>().notNull().default({}),
    updatedBy: text('updated_by'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/** Private key-value storage for plugins (`ctx.store`). */
export const agentPluginKv = pgTable(
    'agent_plugin_kv',
    {
        pluginId: text('plugin_id').notNull(),
        key: text('key').notNull(),
        /** Plain JSON, or `{ enc: "<ciphertext>" }` when stored encrypted. */
        value: jsonb('value').$type<unknown>().notNull(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({ pk: primaryKey({ columns: [table.pluginId, table.key] }) }),
);

export type AgentPluginConfig = typeof agentPluginConfigs.$inferSelect;
