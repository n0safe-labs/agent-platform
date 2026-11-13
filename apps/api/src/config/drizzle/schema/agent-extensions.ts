import { boolean, date, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

/** What an administrator allowed an extension to do, and who may use its tools. Nothing is granted by default. */
export const agentExtensionSettings = pgTable('agent_extension_settings', {
    pluginId: text('plugin_id').primaryKey(),
    /** Permissions granted (subset of tools, ui, events, prompt, network). */
    granted: jsonb('granted').$type<string[]>().notNull().default([]),
    /** Agent roles whose jobs may use the extension's tools. */
    roles: jsonb('roles').$type<string[]>().notNull().default([]),
    /** Projects (`<platform>:<project>`) whose jobs may use them. */
    projects: jsonb('projects').$type<string[]>().notNull().default([]),
    allProjects: boolean('all_projects').notNull().default(false),
    disabledTools: jsonb('disabled_tools').$type<string[]>().notNull().default([]),
    updatedBy: text('updated_by'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/** Every call to an extension tool: who, how long, whether it worked. */
export const agentExtensionCalls = pgTable(
    'agent_extension_calls',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        pluginId: text('plugin_id').notNull(),
        tool: text('tool').notNull(),
        jobId: uuid('job_id'),
        ok: boolean('ok').notNull(),
        ms: integer('ms').notNull().default(0),
        error: text('error'),
        at: timestamp('at').notNull().defaultNow(),
    },
    (table) => ({ atIdx: index('agent_extension_calls_at_idx').on(table.at) }),
);

/**
 * How often agent features are used, per day, project and job. `jobKey` is the job id as text, or '' when there is no job:
 * a NOT NULL sentinel keeps the unique key (and the upsert that increments `count`) simple, since NULLs never collide.
 */
export const agentFeatureUsage = pgTable(
    'agent_feature_usage',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        /** `YYYY-MM-DD` (UTC). */
        day: date('day', { mode: 'string' }).notNull(),
        feature: text('feature').notNull(),
        project: text('project').notNull().default(''),
        jobId: uuid('job_id'),
        jobKey: text('job_key').notNull().default(''),
        count: integer('count').notNull().default(0),
    },
    (table) => ({
        uniqueUse: unique('agent_feature_usage_unique').on(table.day, table.feature, table.project, table.jobKey),
        dayIdx: index('agent_feature_usage_day_idx').on(table.day),
    }),
);

export type AgentExtensionSettingsRow = typeof agentExtensionSettings.$inferSelect;
