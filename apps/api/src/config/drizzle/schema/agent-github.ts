import { pgTable, uuid, text, timestamp, integer, bigint, boolean, jsonb, index } from 'drizzle-orm/pg-core';

// ==========================================
// GITHUB APPS (created via the App Manifest flow)
// ==========================================

export const agentGithubApps = pgTable(
    'agent_github_apps',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        /** GitHub App id (numeric, stored as text for uniformity). */
        appId: text('app_id').notNull(),
        slug: text('slug').notNull().unique(),
        name: text('name').notNull(),
        ownerLogin: text('owner_login'),
        /** `Organization` or `User`: where the App's settings page lives. */
        ownerType: text('owner_type'),
        htmlUrl: text('html_url'),
        clientId: text('client_id'),
        /** AES-256-GCM encrypted secrets (never returned to clients). */
        privateKeyEnc: text('private_key_enc').notNull(),
        webhookSecretEnc: text('webhook_secret_enc').notNull(),
        clientSecretEnc: text('client_secret_enc'),
        /**
         * Optional "machine user": a real GitHub account that can be ASSIGNED issues/PRs (GitHub does not
         * let you assign an App's bot account). Assigning it hands the work to the bot.
         */
        assigneeLogin: text('assignee_login'),
        assigneeGithubId: bigint('assignee_github_id', { mode: 'number' }),
        /** Effective App permissions and events, as GitHub reports them. */
        permissions: jsonb('permissions').$type<Record<string, string>>(),
        events: jsonb('events').$type<string[]>(),
        /** Optional capability packs requested when the App was created. */
        features: jsonb('features').$type<string[]>().default([]),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        appIdIdx: index('agent_github_apps_app_id_idx').on(table.appId),
    }),
);

// ==========================================
// GITHUB INSTALLATIONS
// ==========================================

export const agentGithubInstallations = pgTable(
    'agent_github_installations',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        appId: text('app_id').notNull(),
        installationId: integer('installation_id').notNull().unique(),
        accountLogin: text('account_login').notNull(),
        accountType: text('account_type'),
        repositorySelection: text('repository_selection'),
        suspended: boolean('suspended').notNull().default(false),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        accountIdx: index('agent_github_installations_account_idx').on(table.accountLogin),
    }),
);

// ==========================================
// GITHUB REPOSITORY ACCESS (from installations)
// ==========================================

export const agentGithubRepositories = pgTable(
    'agent_github_repositories',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        installationId: integer('installation_id').notNull(),
        fullName: text('full_name').notNull().unique(),
        private: boolean('private').notNull().default(false),
        defaultBranch: text('default_branch'),
        permissions: jsonb('permissions').$type<Record<string, boolean>>(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        installationIdx: index('agent_github_repositories_installation_idx').on(table.installationId),
    }),
);

export type AgentGithubApp = typeof agentGithubApps.$inferSelect;
export type NewAgentGithubApp = typeof agentGithubApps.$inferInsert;
export type AgentGithubInstallation = typeof agentGithubInstallations.$inferSelect;
export type AgentGithubRepository = typeof agentGithubRepositories.$inferSelect;
