import { bigint, boolean, integer, numeric, pgTable, text, timestamp, unique, uuid, index } from 'drizzle-orm/pg-core';

/**
 * What one job spent: tokens as the agent host reported them (the last cumulative usage event of the session) and, when a
 * price for the model is known, the cost. `cost_usd` null = no price known (`priced` false); it can be filled later by
 * recording again once a price is added. One row per job; recording again overwrites it.
 */
export const agentJobCosts = pgTable(
    'agent_job_costs',
    {
        jobId: uuid('job_id').primaryKey(),
        /** `<platform>:<scope>` of the project the job belongs to. */
        scope: text('scope').notNull(),
        provider: text('provider').notNull().default(''),
        model: text('model').notNull().default(''),
        inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
        outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
        cachedTokens: bigint('cached_tokens', { mode: 'number' }).notNull().default(0),
        costUsd: numeric('cost_usd', { precision: 12, scale: 6 }),
        priced: boolean('priced').notNull().default(false),
        calls: integer('calls').notNull().default(0),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({ scopeIdx: index('agent_job_costs_scope_idx').on(table.scope, table.updatedAt), updatedIdx: index('agent_job_costs_updated_idx').on(table.updatedAt) }),
);

/** A budget threshold already announced for a scope in a month, so it is announced once. */
export const agentBudgetAlerts = pgTable(
    'agent_budget_alerts',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        scope: text('scope').notNull(),
        /** `YYYY-MM` (UTC). */
        month: text('month').notNull(),
        level: integer('level').notNull(),
        at: timestamp('at').notNull().defaultNow(),
    },
    (table) => ({ once: unique('agent_budget_alerts_once').on(table.scope, table.month, table.level) }),
);

export type AgentJobCostRow = typeof agentJobCosts.$inferSelect;
export type NewAgentJobCostRow = typeof agentJobCosts.$inferInsert;
