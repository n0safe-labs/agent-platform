import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** A review, test or investigation (or a playbook) that starts itself on a cron schedule. */
export const agentSchedules = pgTable(
    'agent_schedules',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        name: text('name').notNull(),
        /** `<platform>:<scope>` of the project the work is about. */
        scope: text('scope'),
        /** `owner/name`, or `<code platform>:owner/name`, when no project is given. */
        repository: text('repository'),
        /** Five-field cron, or an `@hourly`-style alias. */
        cron: text('cron').notNull(),
        timezone: text('timezone').notNull().default('UTC'),
        mode: text('mode').notNull(),
        /** A review target (see the reviews contract), stored as given. */
        target: jsonb('target').$type<Record<string, unknown>>().notNull(),
        instruction: text('instruction'),
        environment: text('environment'),
        playbookId: uuid('playbook_id'),
        variables: jsonb('variables').$type<Record<string, string>>().notNull().default({}),
        enabled: boolean('enabled').notNull().default(true),
        /** `skip`: do not start a run while the previous one is still going. `allow`: start regardless. */
        overlap: text('overlap').notNull().default('skip'),
        nextRunAt: timestamp('next_run_at'),
        lastRunAt: timestamp('last_run_at'),
        lastJobId: uuid('last_job_id'),
        lastStatus: text('last_status'),
        runCount: integer('run_count').notNull().default(0),
        createdBy: text('created_by').notNull(),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({ nextRunIdx: index('agent_schedules_next_run_idx').on(table.nextRunAt) }),
);

export const agentScheduleRuns = pgTable(
    'agent_schedule_runs',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        scheduleId: uuid('schedule_id').notNull(),
        jobId: uuid('job_id'),
        at: timestamp('at').notNull().defaultNow(),
        /** `started`, `skipped` or `failed`. */
        status: text('status').notNull(),
        message: text('message').notNull().default(''),
    },
    (table) => ({ scheduleIdx: index('agent_schedule_runs_schedule_idx').on(table.scheduleId, table.at) }),
);

export type AgentScheduleRow = typeof agentSchedules.$inferSelect;
export type NewAgentScheduleRow = typeof agentSchedules.$inferInsert;
export type AgentScheduleRunRow = typeof agentScheduleRuns.$inferSelect;
