import { pgTable, uuid, text, timestamp, boolean, bigint, integer, index, uniqueIndex } from 'drizzle-orm/pg-core';

// ==========================================
// AUTH
// Users sign in with GitHub (the platform's own GitHub App). The users table doubles as the
// allowlist: nobody can sign in unless a row exists (or is created by the App owner / env seed).
// ==========================================

export const agentUsers = pgTable(
    'agent_users',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        /** The platform plugin this account signs in with (`github`, `gitlab`...): ids and logins only mean something inside one. */
        authPlugin: text('auth_plugin').notNull().default('github'),
        /** Lower-cased login on that platform. Pre-registered users have no githubId until first sign-in. */
        login: text('login').notNull(),
        /** Immutable account id on that platform (named for GitHub, where it started), bound at first sign-in (guards against login recycling). */
        githubId: bigint('github_id', { mode: 'number' }),
        name: text('name'),
        avatarUrl: text('avatar_url'),
        role: text('role').$type<'admin' | 'viewer'>().notNull().default('viewer'),
        disabled: boolean('disabled').notNull().default(false),
        createdBy: text('created_by'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        lastLoginAt: timestamp('last_login_at'),
    },
    (table) => ({
        loginIdx: uniqueIndex('agent_users_login_idx').on(table.authPlugin, table.login),
        githubIdIdx: uniqueIndex('agent_users_github_id_idx').on(table.authPlugin, table.githubId),
    }),
);

/** Browser sessions. Only a SHA-256 of the cookie value is stored. */
export const agentSessions = pgTable(
    'agent_sessions',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        tokenHash: text('token_hash').notNull(),
        /** `user` = signed in with GitHub; `setup` = first-run bootstrap (can only create the GitHub App). */
        kind: text('kind').$type<'user' | 'setup'>().notNull().default('user'),
        userId: uuid('user_id').references(() => agentUsers.id, { onDelete: 'cascade' }),
        userAgent: text('user_agent'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
        expiresAt: timestamp('expires_at').notNull(),
    },
    (table) => ({
        hashIdx: uniqueIndex('agent_sessions_token_hash_idx').on(table.tokenHash),
        userIdx: index('agent_sessions_user_idx').on(table.userId),
        expiresIdx: index('agent_sessions_expires_idx').on(table.expiresAt),
    }),
);

/** Personal API tokens for scripts/CI (Bearer). Only a SHA-256 of the token is stored. */
export const agentApiTokens = pgTable(
    'agent_api_tokens',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        name: text('name').notNull(),
        tokenHash: text('token_hash').notNull(),
        /** Display prefix (e.g. `apt_ab12`) so tokens can be recognised without storing them. */
        prefix: text('prefix').notNull(),
        role: text('role').$type<'admin' | 'viewer'>().notNull().default('viewer'),
        createdBy: text('created_by'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        lastUsedAt: timestamp('last_used_at'),
        expiresAt: timestamp('expires_at'),
        revokedAt: timestamp('revoked_at'),
    },
    (table) => ({
        hashIdx: uniqueIndex('agent_api_tokens_hash_idx').on(table.tokenHash),
    }),
);

/**
 * People who tried to sign in but are not allowed (yet). Identity comes from GitHub's own OAuth
 * response, so an admin can approve them with a click instead of typing a login.
 */
export const agentAccessRequests = pgTable(
    'agent_access_requests',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        authPlugin: text('auth_plugin').notNull().default('github'),
        githubId: bigint('github_id', { mode: 'number' }).notNull(),
        login: text('login').notNull(),
        name: text('name'),
        avatarUrl: text('avatar_url'),
        attempts: integer('attempts').notNull().default(1),
        firstRequestedAt: timestamp('first_requested_at').notNull().defaultNow(),
        lastRequestedAt: timestamp('last_requested_at').notNull().defaultNow(),
    },
    (table) => ({
        githubIdIdx: uniqueIndex('agent_access_requests_github_id_idx').on(table.authPlugin, table.githubId),
    }),
);

export type AgentAccessRequest = typeof agentAccessRequests.$inferSelect;
export type AgentUser = typeof agentUsers.$inferSelect;
export type AgentSession = typeof agentSessions.$inferSelect;
export type AgentApiToken = typeof agentApiTokens.$inferSelect;
