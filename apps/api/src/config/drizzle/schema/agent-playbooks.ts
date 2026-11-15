import { boolean, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** One variable a playbook asks for when it is run. */
export interface PlaybookVariableDef {
    key: string;
    label: string;
    type: 'text' | 'multiline' | 'repository' | 'pull_request' | 'environment' | 'select' | 'number';
    required: boolean;
    default: string | null;
    options: string[];
    help: string;
}

/** Reusable, parameterised task templates: what to look at is filled in by a person (or a schedule) each time it runs. */
export const agentPlaybooks = pgTable('agent_playbooks', {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull().default('General'),
    icon: text('icon'),
    /** review | test | investigate */
    mode: text('mode').notNull().default('investigate'),
    /** The template: `{{key}}` placeholders only. */
    instruction: text('instruction').notNull(),
    variables: jsonb('variables').$type<PlaybookVariableDef[]>().notNull().default([]),
    /** The variable that supplies the target (a repository or a pull request). */
    targetVariable: text('target_variable'),
    environmentVariable: text('environment_variable'),
    /** `global`, or `<platform>:<project>`. */
    scope: text('scope').notNull().default('global'),
    builtin: boolean('builtin').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    /** The shipped version a built-in was last refreshed from (0 for custom playbooks). */
    version: integer('version').notNull().default(0),
    createdBy: text('created_by').notNull().default('system'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export type AgentPlaybookRow = typeof agentPlaybooks.$inferSelect;
export type NewAgentPlaybookRow = typeof agentPlaybooks.$inferInsert;
