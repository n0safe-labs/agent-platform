import {
    pgTable,
    uuid,
    text,
    timestamp,
    integer,
    boolean,
    jsonb,
    pgEnum,
    unique,
    index,
    bigint,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

// ==========================================
// AGENT PLATFORM ENUMS
// ==========================================

/** Explicit job lifecycle. Never collapse this to a boolean running flag. */
export const agentJobStateEnum = pgEnum('agent_job_state', [
    'QUEUED',
    'SCHEDULING',
    'PROVISIONING',
    'STARTING',
    'RUNNING',
    'WAITING_FOR_INPUT',
    'VALIDATING',
    'PUBLISHING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'TIMED_OUT',
    'CLEANING_UP',
]);

export const agentJobTriggerEnum = pgEnum('agent_job_trigger', [
    'issue_label',
    'assigned',
    'issue_opened',
    'issue_comment',
    'manual',
    'retry',
    'mention',
    'pull_request',
    'sub_agent',
]);

export const agentJobEventLevelEnum = pgEnum('agent_job_event_level', ['debug', 'info', 'warn', 'error']);

export const agentJobCleanupStateEnum = pgEnum('agent_job_cleanup_state', [
    'pending',
    'in_progress',
    'done',
    'failed',
]);

// ==========================================
// AGENT JOBS
// The durable authority on what is running. Process memory is only a cache.
// ==========================================

export const agentJobs = pgTable(
    'agent_jobs',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        // Deduplication key derived from the triggering event (e.g. delivery+issue).
        idempotencyKey: text('idempotency_key').notNull().unique(),
        trigger: agentJobTriggerEnum('trigger').notNull(),
        triggerActor: text('trigger_actor'),
        state: agentJobStateEnum('state').notNull().default('QUEUED'),

        // Where the work came from (and where the bot answers) and where the code lives. They are different
        // plugins when, say, a Jira ticket is solved in a GitHub repository.
        /** Platform plugin the request arrived on. */
        sourcePlugin: text('source_plugin').notNull().default('github'),
        /** The repository or project on that platform; null = the same as `repositoryFullName` (legacy rows, GitHub). */
        sourceScope: text('source_scope'),
        /** Platform plugin that hosts the code (clone, push, pull request). */
        codePlugin: text('code_plugin').notNull().default('github'),

        // Repository context (auditable base revision). `repositoryFullName` is the CODE repository.
        ownerId: text('owner_id'),
        repositoryFullName: text('repository_full_name').notNull(),
        repositoryId: integer('repository_id'),
        issueNumber: integer('issue_number').notNull(),
        issueTitle: text('issue_title'),
        issueUrl: text('issue_url'),
        baseRef: text('base_ref'),
        baseSha: text('base_sha'),
        prompt: text('prompt'),

        /** Which agent role runs this job: issue_solver, code_reviewer, issue_triage. */
        role: text('role').notNull().default('issue_solver'),
        /** The kind of work item: issue or pull_request. */
        targetType: text('target_type').notNull().default('issue'),
        /** Parent job when this job was spawned as a sub-agent. */
        parentJobId: uuid('parent_job_id'),
        /** Cross-repository references the job may read/write (scoped). */
        linkedRefs: jsonb('linked_refs')
            .$type<Array<{ repositoryFullName: string; number: number; type: 'issue' | 'pull_request' }>>()
            .default([]),
        /** Handles that were mentioned to trigger this job. */
        mentionedHandles: jsonb('mentioned_handles').$type<string[]>().default([]),

        // Runtime identity.
        workerRuntime: text('worker_runtime'),
        workerId: text('worker_id'),
        agentHostUrl: text('agent_host_url'),
        agentProvider: text('agent_provider'),
        /** Comment that carried the trigger, if any (acknowledged with a reaction). */
        triggerCommentId: bigint('trigger_comment_id', { mode: 'number' }),
        /** What the person asked for in the mention (the text around the bot's handle); fed to the agent as the request. */
        triggerRequest: text('trigger_request'),
        /** Policy as resolved when the job was created (audit: what allowed this). */
        policySnapshot: jsonb('policy_snapshot').$type<Record<string, unknown>>(),
        agentModel: text('agent_model'),
        sessionUri: text('session_uri'),
        chatUri: text('chat_uri'),
        eventSeq: integer('event_seq').notNull().default(0),

        // Scheduling / limits.
        attempts: integer('attempts').notNull().default(0),
        maxAttempts: integer('max_attempts').notNull().default(3),
        nextAttemptAt: timestamp('next_attempt_at'),
        timeoutSeconds: integer('timeout_seconds').notNull().default(900),
        lastHeartbeatAt: timestamp('last_heartbeat_at'),

        // Outcome.
        failureKind: text('failure_kind'),
        failureMessage: text('failure_message'),
        validation: jsonb('validation').$type<Record<string, unknown>>(),
        artifactPath: text('artifact_path'),
        branchName: text('branch_name'),
        pullRequestUrl: text('pull_request_url'),
        resultSummary: text('result_summary'),
        cleanupState: agentJobCleanupStateEnum('cleanup_state').notNull().default('pending'),
        cleanupAttempts: integer('cleanup_attempts').notNull().default(0),

        startedAt: timestamp('started_at'),
        finishedAt: timestamp('finished_at'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        stateIdx: index('agent_jobs_state_created_idx').on(table.state, table.createdAt),
        repositoryIdx: index('agent_jobs_repository_idx').on(table.repositoryFullName, table.createdAt),
        issueIdx: index('agent_jobs_issue_idx').on(table.repositoryFullName, table.issueNumber),
    }),
);

// ==========================================
// AGENT JOB EVENTS (append-only lifecycle log)
// ==========================================

export const agentJobEvents = pgTable(
    'agent_job_events',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        jobId: uuid('job_id')
            .notNull()
            .references(() => agentJobs.id, { onDelete: 'cascade' }),
        // Per-job monotonic sequence used as the streaming cursor.
        seq: integer('seq').notNull(),
        type: text('type').notNull(),
        level: agentJobEventLevelEnum('level').notNull().default('info'),
        message: text('message'),
        payload: jsonb('payload').$type<Record<string, unknown>>(),
        createdAt: timestamp('created_at').notNull().defaultNow(),
    },
    (table) => ({
        uniqueSeqPerJob: unique().on(table.jobId, table.seq),
        jobSeqIdx: index('agent_job_events_job_seq_idx').on(table.jobId, table.seq),
    }),
);

// ==========================================
// AGENT REPOSITORY CONFIGS
// Per-repository trigger policy and runtime limits.
// ==========================================

export const agentRepositoryConfigs = pgTable(
    'agent_repository_configs',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        /** Platform plugin whose work scope this policy governs. */
        sourcePlugin: text('source_plugin').notNull().default('github'),
        /** The work scope: a repository (`owner/name`) or a project key, on `sourcePlugin`. */
        repositoryFullName: text('repository_full_name').notNull(),
        enabled: boolean('enabled').notNull().default(true),
        baseBranch: text('base_branch').notNull().default('main'),

        // Triggering policy (safe by default).
        triggerLabel: text('trigger_label').notNull().default('agent-ready'),
        triggerOnIssueOpened: boolean('trigger_on_issue_opened').notNull().default(false),
        commentCommand: text('comment_command').notNull().default('/agent run'),
        allowedActors: jsonb('allowed_actors').$type<string[]>().default([]),

        // Runtime selection / limits.
        agentProvider: text('agent_provider').notNull().default('copilot'),
        agentImage: text('agent_image'),
        networkName: text('network_name'),
        workerCpus: text('worker_cpus').notNull().default('1'),
        workerMemoryMb: integer('worker_memory_mb').notNull().default(2048),
        workerPidsLimit: integer('worker_pids_limit').notNull().default(512),
        jobTimeoutSeconds: integer('job_timeout_seconds').notNull().default(900),
        maxConcurrentJobs: integer('max_concurrent_jobs').notNull().default(1),

        // Publication policy.
        publishDraftPr: boolean('publish_draft_pr').notNull().default(true),

        // GitHub / cross-repository access.
        useInstallationId: integer('use_installation_id'),
        /** Handles (e.g. "@my-agent") that trigger a job when mentioned in an issue/PR. */
        mentionHandles: jsonb('mention_handles').$type<string[]>().default([]),
        /** Roles enabled for this repository: issue_solver, code_reviewer, issue_triage. */
        roles: jsonb('roles').$type<string[]>().default(['issue_solver']),
        /** Repositories this repository's jobs may read/write (empty = this repo only). */
        scopeRepositories: jsonb('scope_repositories').$type<string[]>().default([]),
        autoReviewPullRequests: boolean('auto_review_pull_requests').notNull().default(false),
        /** Label that routes an issue to the triage role; null = "agent-review". */
        reviewLabel: text('review_label'),
        createIssues: boolean('create_issues').notNull().default(false),
        createSubAgents: boolean('create_sub_agents').notNull().default(false),
        maxSubAgents: integer('max_sub_agents').notNull().default(0),

        // Richer policy (see modules/agent-jobs/policy).
        /** Model asked of the provider (a value from the provider's model list); null = provider default. */
        agentModel: text('agent_model'),
        allowMention: boolean('allow_mention').notNull().default(true),
        allowLabel: boolean('allow_label').notNull().default(true),
        allowAssignment: boolean('allow_assignment').notNull().default(true),
        /** Which kinds of work the bot may take: issue, pull_request. */
        targetKinds: jsonb('target_kinds').$type<string[]>().notNull().default(['issue', 'pull_request']),
        /** Only act on items carrying at least one of these labels (empty = no constraint). */
        requireLabels: jsonb('require_labels').$type<string[]>().notNull().default([]),
        /** Never act on items carrying any of these labels. */
        blockLabels: jsonb('block_labels').$type<string[]>().notNull().default([]),
        /** How much the bot says on the issue/PR: off | status | detailed. */
        followUp: text('follow_up').notNull().default('status'),
        /** Most jobs started per rolling 24h in this repository (0 = unlimited). */
        dailyJobLimit: integer('daily_job_limit').notNull().default(0),
        /** Most jobs started per rolling 30 days in this repository (0 = unlimited). */
        monthlyJobLimit: integer('monthly_job_limit').notNull().default(0),
        /** Providers / models a job may use (empty = any). */
        allowedProviders: jsonb('allowed_providers').$type<string[]>().notNull().default([]),
        allowedModels: jsonb('allowed_models').$type<string[]>().notNull().default([]),
        /** Files a job may change (empty allow = anywhere) and files it may never touch. */
        allowedPaths: jsonb('allowed_paths').$type<string[]>().notNull().default([]),
        blockedPaths: jsonb('blocked_paths').$type<string[]>().notNull().default([]),
        /** React to replies on threads the bot already works on, without a new mention. */
        followReplies: boolean('follow_replies').notNull().default(false),
        /** Operator guidance for the agent: how the project works, where code goes, conventions. */
        instructions: text('instructions').notNull().default(''),
        /** Harness plugin id whose system prompt this project's jobs run under; null = the platform's default harness. */
        harness: text('harness'),
        /** The agent may ask for access to repositories outside the project (an admin decides). */
        allowAccessRequests: boolean('allow_access_requests').notNull().default(true),
        /** How much the agent may involve people: interactive (may ask) | autonomous (decides alone, never waits). */
        autonomy: text('autonomy').notNull().default('interactive'),
        /** The most model calls one run may use; the last one is a wrap-up (the agent summarises where it stopped). */
        maxSteps: integer('max_steps').notNull().default(60),
        /** How much of the agent's own toolbox it gets: full | no-shell | read-only. */
        toolPreset: text('tool_preset').notNull().default('full'),
        /** How much care a run gets: auto (assessed per task) | quick | standard | thorough. Decides the advisor and verifier phases. */
        effort: text('effort').notNull().default('auto'),

        createdBy: text('created_by'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        enabledIdx: index('agent_repository_configs_enabled_idx').on(table.enabled),
        scopeUnique: unique('agent_repository_configs_scope_unique').on(table.sourcePlugin, table.repositoryFullName),
    }),
);

// ==========================================
// BINDINGS: which code a work scope is applied against
// ==========================================

/**
 * Chains a source of work to a place code lives: "Jira project PROJ is solved in acme/app on GitHub". A scope with no
 * binding falls back to itself when its platform also hosts code (a GitHub repository is its own code repository).
 */
export const agentBindings = pgTable(
    'agent_bindings',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        sourcePlugin: text('source_plugin').notNull(),
        sourceScope: text('source_scope').notNull(),
        codePlugin: text('code_plugin').notNull(),
        codeRepository: text('code_repository').notNull(),
        /** Branch pull requests are based on; null = the repository's default branch. */
        baseBranch: text('base_branch'),
        enabled: boolean('enabled').notNull().default(true),
        updatedBy: text('updated_by'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        scopeUnique: unique('agent_bindings_scope_unique').on(table.sourcePlugin, table.sourceScope),
    }),
);

// ==========================================
// AI ROUTING RULES: which provider/model serves which work
// ==========================================

/**
 * An ordered list; the first rule whose matchers all fit the work decides the AI provider (and model). Empty matcher
 * lists mean "any". Rules are checked before a repository policy's own provider, which is the fallback.
 */
export const agentProviderRules = pgTable('agent_provider_rules', {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Lowest first. */
    position: integer('position').notNull().default(0),
    name: text('name').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    // Matchers (all must fit; empty = any).
    sourcePlugin: text('source_plugin'),
    /** Glob over the work scope (`acme/*`, `PROJ`). */
    scopePattern: text('scope_pattern'),
    codePlugin: text('code_plugin'),
    /** Glob over the code repository. */
    repositoryPattern: text('repository_pattern'),
    roles: jsonb('roles').$type<string[]>().notNull().default([]),
    kinds: jsonb('kinds').$type<string[]>().notNull().default([]),
    /** The item must carry at least one of these labels. */
    labels: jsonb('labels').$type<string[]>().notNull().default([]),
    // Decision.
    agentProvider: text('agent_provider').notNull(),
    agentModel: text('agent_model'),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// ==========================================
// PER-PROJECT POLICY OVERLAYS
// ==========================================

/**
 * A policy overlay for one project (board) of the code host. It can only narrow what a repository policy allows
 * (roles, triggers, labels...) or pick a provider/model; it never widens the repository's permissions.
 */
export const agentProjectPolicies = pgTable('agent_project_policies', {
    /** Host project id (a GitHub Projects v2 node id). */
    projectId: text('project_id').primaryKey(),
    title: text('title').notNull(),
    owner: text('owner').notNull(),
    url: text('url'),
    enabled: boolean('enabled').notNull().default(true),
    overrides: jsonb('overrides').$type<Record<string, unknown>>().notNull().default({}),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// ==========================================
// WEBHOOK DELIVERIES (idempotency ledger + why nothing happened)
// ==========================================

export const agentWebhookDeliveries = pgTable(
    'agent_webhook_deliveries',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        deliveryId: text('delivery_id').notNull().unique(),
        /** Platform plugin the delivery arrived on (`github`, `jira`). */
        sourcePlugin: text('source_plugin').notNull().default('github'),
        event: text('event').notNull(),
        action: text('action'),
        repositoryFullName: text('repository_full_name'),
        /** `created` (a job started) | `ignored` | `rejected` | `refreshed` (a directory change). */
        outcome: text('outcome'),
        /** Why: the policy's refusal, "duplicate delivery", "event authored by a bot"... */
        reason: text('reason'),
        jobId: uuid('job_id').references(() => agentJobs.id, { onDelete: 'set null' }),
        receivedAt: timestamp('received_at').notNull().defaultNow(),
    },
    (table) => ({
        receivedIdx: index('agent_webhook_deliveries_received_idx').on(table.receivedAt),
        sourceIdx: index('agent_webhook_deliveries_source_idx').on(table.sourcePlugin, table.receivedAt),
    }),
);

// ==========================================
// PROJECT REPOSITORIES: what a work scope's agent may read or change
// ==========================================

/**
 * Repositories a work scope's jobs may use besides its primary code repository (its binding, or itself). `read`
 * repositories are reference checkouts; `write` ones are full checkouts the job publishes its own pull request to.
 */
export const agentScopeRepositories = pgTable(
    'agent_scope_repositories',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        sourcePlugin: text('source_plugin').notNull(),
        sourceScope: text('source_scope').notNull(),
        codePlugin: text('code_plugin').notNull(),
        repository: text('repository').notNull(),
        /** `read` | `write`. */
        access: text('access').notNull().default('read'),
        /** What this repository is for, shown to the agent ("the API; database migrations go here"). */
        purpose: text('purpose').notNull().default(''),
        /** Branch pull requests are based on; null = the repository's default branch. */
        baseBranch: text('base_branch'),
        updatedBy: text('updated_by'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({
        repoUnique: unique('agent_scope_repositories_unique').on(table.sourcePlugin, table.sourceScope, table.codePlugin, table.repository),
    }),
);

/** The agent asked for a repository it was not given. An admin approves (for this job, or for the project) or denies. */
export const agentRepoAccessRequests = pgTable(
    'agent_repo_access_requests',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        jobId: uuid('job_id')
            .notNull()
            .references(() => agentJobs.id, { onDelete: 'cascade' }),
        sourcePlugin: text('source_plugin').notNull(),
        sourceScope: text('source_scope').notNull(),
        codePlugin: text('code_plugin').notNull(),
        repository: text('repository').notNull(),
        access: text('access').notNull(),
        reason: text('reason').notNull().default(''),
        /** `pending` | `approved` | `denied`. */
        status: text('status').notNull().default('pending'),
        /** Approved for every future job of the project, not only this one. */
        remember: boolean('remember').notNull().default(false),
        decidedBy: text('decided_by'),
        decidedAt: timestamp('decided_at'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
    },
    (table) => ({
        jobIdx: index('agent_repo_access_requests_job_idx').on(table.jobId),
        statusIdx: index('agent_repo_access_requests_status_idx').on(table.status),
    }),
);

/**
 * Links between platforms: work from a source may use a target (a platform and a glob over its repositories or projects)
 * for some capabilities: read or write code, create sub-issues, notify, or simply appear in pickers. See
 * modules/agent-jobs/utils/platform-links.ts for the rules.
 */
export const agentPlatformLinks = pgTable('agent_platform_links', {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    /** Lowest first. */
    position: integer('position').notNull().default(0),
    sourcePlugin: text('source_plugin'),
    sourcePattern: text('source_pattern'),
    targetPlugin: text('target_plugin').notNull(),
    targetPattern: text('target_pattern').notNull().default('*'),
    capabilities: jsonb('capabilities').$type<string[]>().notNull().default([]),
    roles: jsonb('roles').$type<string[]>().notNull().default([]),
    kinds: jsonb('kinds').$type<string[]>().notNull().default([]),
    labels: jsonb('labels').$type<string[]>().notNull().default([]),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export type AgentPlatformLinkRow = typeof agentPlatformLinks.$inferSelect;

/**
 * Settings for part of the work: one project, code repository, board or epic. Layered over the repository's own
 * configuration when a job runs. See modules/agent-jobs/utils/scoped-settings.ts for the rules.
 */
export const agentScopedSettings = pgTable('agent_scoped_settings', {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    /** Lowest first within a level. */
    position: integer('position').notNull().default(0),
    /** project | repository | board | epic */
    level: text('level').notNull(),
    sourcePlugin: text('source_plugin'),
    pattern: text('pattern').notNull().default('*'),
    overrides: jsonb('overrides').$type<Record<string, unknown>>().notNull().default({}),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export type AgentScopedSettingRow = typeof agentScopedSettings.$inferSelect;

// ==========================================
// SHARED CONTEXT: memory, claims, messages and the orchestrator
// ==========================================

/**
 * What agents (and people) have learned that later runs should know: a convention, a decision and why, a trap, a how-to.
 * `scope` is `global`, a project (`<platform>:<scope>`) or one code repository (`repo:<platform>:<repository>`).
 * Retrieval is lexical (see utils/retrieval.ts), so no vector database is needed.
 */
export const agentMemories = pgTable(
    'agent_memories',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        scope: text('scope').notNull(),
        /** fact | decision | convention | pitfall | howto */
        kind: text('kind').notNull().default('fact'),
        title: text('title').notNull(),
        body: text('body').notNull(),
        tags: jsonb('tags').$type<string[]>().notNull().default([]),
        /** `agent` or `user:<name>`. */
        author: text('author').notNull().default('agent'),
        sourceJobId: uuid('source_job_id'),
        /** A pinned memory is always offered first. */
        pinned: boolean('pinned').notNull().default(false),
        /** How many runs were given it. */
        uses: integer('uses').notNull().default(0),
        expiresAt: timestamp('expires_at'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
    },
    (table) => ({ scopeIdx: index('agent_memories_scope_idx').on(table.scope) }),
);

/** The files an agent says it is about to change, so others (and the orchestrator) can see overlap before it becomes a conflict. */
export const agentClaims = pgTable(
    'agent_claims',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        jobId: uuid('job_id').notNull(),
        codePlugin: text('code_plugin').notNull(),
        repository: text('repository').notNull(),
        paths: jsonb('paths').$type<string[]>().notNull().default([]),
        intent: text('intent').notNull().default(''),
        createdAt: timestamp('created_at').notNull().defaultNow(),
        updatedAt: timestamp('updated_at').notNull().defaultNow(),
        /** Set when the job ends: a claim only counts while its job runs. */
        releasedAt: timestamp('released_at'),
    },
    (table) => ({ jobRepo: unique('agent_claims_job_repo_unique').on(table.jobId, table.codePlugin, table.repository), activeIdx: index('agent_claims_active_idx').on(table.releasedAt) }),
);

/** Agents talking to each other, and the orchestrator and people talking to agents. */
export const agentMessages = pgTable(
    'agent_messages',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        /** Null when it comes from the orchestrator or a person. */
        fromJobId: uuid('from_job_id'),
        /** Null = everyone in `scope`. */
        toJobId: uuid('to_job_id'),
        /** The project the message belongs to (`<platform>:<scope>`), for broadcasts. */
        scope: text('scope').notNull().default(''),
        /** note | question | warning | hold | conflict */
        kind: text('kind').notNull().default('note'),
        body: text('body').notNull(),
        /** agent | orchestrator | user */
        source: text('source').notNull().default('agent'),
        createdAt: timestamp('created_at').notNull().defaultNow(),
    },
    (table) => ({ toIdx: index('agent_messages_to_idx').on(table.toJobId), scopeIdx: index('agent_messages_scope_idx').on(table.scope) }),
);

/** What the orchestrator noticed and did, newest first in the dashboard. */
export const agentOrchestratorLog = pgTable(
    'agent_orchestrator_log',
    {
        id: uuid('id').primaryKey().defaultRandom(),
        at: timestamp('at').notNull().defaultNow(),
        /** info | warn | action */
        level: text('level').notNull().default('info'),
        /** duplicate | overlap | hold | interrupt | note | stuck | mode */
        kind: text('kind').notNull(),
        message: text('message').notNull(),
        jobIds: jsonb('job_ids').$type<string[]>().notNull().default([]),
        payload: jsonb('payload').$type<Record<string, unknown>>(),
    },
    (table) => ({ atIdx: index('agent_orchestrator_log_at_idx').on(table.at) }),
);

/** One row: how far the orchestrator may go. `off` watches nothing, `advise` only tells, `act` may hold or interrupt. */
export const agentOrchestratorSettings = pgTable('agent_orchestrator_settings', {
    id: text('id').primaryKey().default('default'),
    mode: text('mode').notNull().default('advise'),
    updatedBy: text('updated_by'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export type AgentMemoryRow = typeof agentMemories.$inferSelect;
export type AgentClaimRow = typeof agentClaims.$inferSelect;
export type AgentMessageRow = typeof agentMessages.$inferSelect;
export type AgentOrchestratorLogRow = typeof agentOrchestratorLog.$inferSelect;
export type AgentScopeRepository = typeof agentScopeRepositories.$inferSelect;
export type AgentRepoAccessRequest = typeof agentRepoAccessRequests.$inferSelect;

// ==========================================
// RELATIONS
// ==========================================

export const agentJobsRelations = relations(agentJobs, ({ many }) => ({
    events: many(agentJobEvents),
}));

export const agentJobEventsRelations = relations(agentJobEvents, ({ one }) => ({
    job: one(agentJobs, {
        fields: [agentJobEvents.jobId],
        references: [agentJobs.id],
    }),
}));

export type AgentProjectPolicy = typeof agentProjectPolicies.$inferSelect;
export type NewAgentProjectPolicy = typeof agentProjectPolicies.$inferInsert;
export type AgentJob = typeof agentJobs.$inferSelect;
export type NewAgentJob = typeof agentJobs.$inferInsert;
export type AgentJobEvent = typeof agentJobEvents.$inferSelect;
export type NewAgentJobEvent = typeof agentJobEvents.$inferInsert;
export type AgentRepositoryConfig = typeof agentRepositoryConfigs.$inferSelect;
export type NewAgentRepositoryConfig = typeof agentRepositoryConfigs.$inferInsert;
export type AgentWebhookDelivery = typeof agentWebhookDeliveries.$inferSelect;
