import { z } from 'zod';

export const agentRoleSchema = z.enum(['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator']);
export const agentTargetTypeSchema = z.enum(['issue', 'pull_request']);
/** What a JOB is about: a ticket or pull request, or (for reviews, tests and investigations) a release, commits, a repository, a patch, a document or just a task. */
export const agentJobTargetTypeSchema = z.enum(['issue', 'pull_request', 'release', 'commits', 'repository', 'diff', 'text', 'task']);

export const agentLinkedRefSchema = z.object({
    repositoryFullName: z.string().min(3),
    number: z.number().int().positive(),
    type: agentTargetTypeSchema,
});

export const agentJobStateSchema = z.enum([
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

export const agentJobTriggerSchema = z.enum([
    'issue_label',
    'assigned',
    'issue_opened',
    'issue_comment',
    'manual',
    'retry',
    'mention',
    'pull_request',
    'sub_agent',
    'ci_fix',
]);

export const agentJobEventLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);

export const agentJobCleanupStateSchema = z.enum(['pending', 'in_progress', 'done', 'failed']);

export const agentJobEventSchema = z.object({
    id: z.string(),
    seq: z.number(),
    type: z.string(),
    level: agentJobEventLevelSchema,
    /** Already sanitized: never carries provider tokens or secrets. */
    message: z.string().nullable(),
    payload: z.record(z.string(), z.unknown()).nullable(),
    createdAt: z.string(),
});

/** Why the scheduler cannot claim a queued job right now. A label is ready to show; the code is stable. */
export const agentJobQueueBlockerSchema = z.object({
    code: z.enum(['paused', 'retry-scheduled', 'attempts-exhausted', 'admission', 'quota']),
    label: z.string(),
});

/**
 * The scheduler's own view of one queued job. Position and wait are estimates computed on the server from its counts
 * and the observed run time: the queue changes between reads, so neither is a promise.
 */
export const agentJobQueuePlaceSchema = z.object({
    /** 1-based place in the scheduler's claim order. */
    position: z.number().int().positive(),
    blockers: z.array(agentJobQueueBlockerSchema),
    /** When the scheduler may claim this job again (a backoff), or null. */
    nextAttemptAt: z.string().nullable(),
    /** Null when no run duration has been observed yet. */
    estimatedWaitMs: z.number().nullable(),
    estimatedStartAt: z.string().nullable(),
});

export type AgentJobQueueBlocker = z.infer<typeof agentJobQueueBlockerSchema>;
export type AgentJobQueuePlace = z.infer<typeof agentJobQueuePlaceSchema>;

export const agentJobSummarySchema = z.object({
    id: z.string(),
    state: agentJobStateSchema,
    trigger: agentJobTriggerSchema,
    triggerActor: z.string().nullable(),
    role: agentRoleSchema,
    targetType: agentJobTargetTypeSchema,
    parentJobId: z.string().nullable(),
    /** The assistant conversation that started this job, when one did. */
    originConversationId: z.string().nullable(),
    /** The CODE repository (where the checkout, branch and pull request are). */
    repositoryFullName: z.string(),
    /** Platform the request came from, and the repository/project on it. */
    sourcePlugin: z.string(),
    sourceScope: z.string(),
    /** The item as people write it on its platform: `PROJ-12`, `owner/name#7`. */
    sourceRef: z.string(),
    /** Platform that hosts the code. */
    codePlugin: z.string(),
    issueNumber: z.number(),
    issueTitle: z.string().nullable(),
    issueUrl: z.string().nullable(),
    baseRef: z.string().nullable(),
    agentProvider: z.string().nullable(),
    agentModel: z.string().nullable(),
    workerId: z.string().nullable(),
    /** Higher runs first; ties are broken by creation time (oldest first). */
    priority: z.number().optional(),
    /** A person paused this job: queued jobs are not claimed, running ones stop between tool calls. */
    paused: z.boolean().optional(),
    /** When the scheduler may claim a queued job again (a backoff after a transient failure). */
    nextAttemptAt: z.string().nullable().optional(),
    attempts: z.number(),
    maxAttempts: z.number(),
    branchName: z.string().nullable(),
    pullRequestUrl: z.string().nullable(),
    failureKind: z.string().nullable(),
    failureMessage: z.string().nullable(),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    durationMs: z.number().nullable(),
    /** Why a job in WAITING_FOR_INPUT waits: a person's answer, or an administrator's decision on repository access. Null otherwise. */
    waitingFor: z.enum(['answer', 'access']).nullable(),
    /** Server-computed queue place; present on queued jobs when the server could compute one. */
    queue: agentJobQueuePlaceSchema.optional(),
});

export const agentJobDetailSchema = agentJobSummarySchema.extend({
    projectId: z.string().nullable(),
    baseSha: z.string().nullable(),
    workerRuntime: z.string().nullable(),
    agentHostUrl: z.string().nullable(),
    sessionUri: z.string().nullable(),
    chatUri: z.string().nullable(),
    lastHeartbeatAt: z.string().nullable(),
    nextAttemptAt: z.string().nullable(),
    pausedAt: z.string().nullable().optional(),
    timeoutSeconds: z.number(),
    validation: z.record(z.string(), z.unknown()).nullable(),
    artifactPath: z.string().nullable(),
    resultSummary: z.string().nullable(),
    cleanupState: agentJobCleanupStateSchema,
    cleanupAttempts: z.number(),
    prompt: z.string().nullable(),
    linkedRefs: z.array(agentLinkedRefSchema),
    mentionedHandles: z.array(z.string()),
});

export const agentSimilarIssueSchema = z.object({
    number: z.number(),
    title: z.string(),
    repositoryFullName: z.string(),
    state: z.string().optional(),
    score: z.number(),
});

/** Per-project MCP settings: which global server this project uses, and the headers it needs (API keys, tenant...). */
export const projectMcpConfigSchema = z.record(
    z.string().max(40),
    z.object({
        enabled: z.boolean().optional(),
        headers: z.record(z.string().max(120), z.string().max(2000)).optional(),
    }),
);
export type ProjectMcpConfig = z.infer<typeof projectMcpConfigSchema>;

export const agentRepositoryConfigSchema = z.object({
    id: z.string(),
    /** Platform whose work scope this policy governs. */
    sourcePlugin: z.string(),
    /** The work scope: a repository or a project. */
    repositoryFullName: z.string(),
    projectId: z.string().nullable(),
    enabled: z.boolean(),
    baseBranch: z.string(),
    triggerLabel: z.string(),
    triggerOnIssueOpened: z.boolean(),
    commentCommand: z.string(),
    allowedActors: z.array(z.string()),
    mentionHandles: z.array(z.string()),
    roles: z.array(agentRoleSchema),
    scopeRepositories: z.array(z.string()),
    useInstallationId: z.number().nullable(),
    autoReviewPullRequests: z.boolean(),
    reviewLabel: z.string().nullable(),
    createIssues: z.boolean(),
    createSubAgents: z.boolean(),
    maxSubAgents: z.number(),
    agentProvider: z.string(),
    agentImage: z.string().nullable(),
    networkName: z.string().nullable(),
    workerCpus: z.string(),
    workerMemoryMb: z.number(),
    workerPidsLimit: z.number(),
    jobTimeoutSeconds: z.number(),
    maxConcurrentJobs: z.number(),
    publishDraftPr: z.boolean(),
    agentModel: z.string().nullable(),
    allowMention: z.boolean(),
    allowLabel: z.boolean(),
    allowAssignment: z.boolean(),
    targetKinds: z.array(z.enum(['issue', 'pull_request'])),
    requireLabels: z.array(z.string()),
    blockLabels: z.array(z.string()),
    followUp: z.enum(['off', 'status', 'detailed']),
    dailyJobLimit: z.number(),
    monthlyJobLimit: z.number(),
    allowedProviders: z.array(z.string()),
    allowedModels: z.array(z.string()),
    allowedPaths: z.array(z.string()),
    blockedPaths: z.array(z.string()),
    followReplies: z.boolean(),
    /** Operator guidance given to the agent: how the project works, where code goes. */
    instructions: z.string(),
    /** Harness plugin id for this project's jobs; null = the default harness. */
    harness: z.string().nullable(),
    /** Versioned Studio harness document key; null = the plugin/default prompt. */
    harnessDocument: z.string().nullable(),
    /** Pinned Studio harness document version; null = current. */
    harnessDocumentVersion: z.number().nullable(),
    /** The agent may ask for more repositories; an admin decides. */
    allowAccessRequests: z.boolean(),
    /** interactive: the agent may ask people; autonomous: it decides alone and never waits. */
    autonomy: z.enum(['interactive', 'autonomous']),
    /** The most model calls one run may use. */
    maxSteps: z.number(),
    /** How much of the agent's toolbox it gets: everything, no shell, or only looking. */
    toolPreset: z.enum(['full', 'no-shell', 'read-only']),
    /** How much care a run gets: auto assesses each task; quick does it, standard adds a verifier, thorough adds an advisor first. */
    effort: z.enum(['auto', 'quick', 'standard', 'thorough']),
    /** MCP servers this project uses and the headers each needs. Empty = every globally enabled server. */
    mcpServers: projectMcpConfigSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
});

export const agentRuntimeHealthSchema = z.object({
    workerRuntime: z.object({
        name: z.string(),
        ok: z.boolean(),
        detail: z.string().optional(),
    }),
    ahpProtocolVersion: z.string(),
    providers: z.array(
        z.object({
            id: z.string(),
            name: z.string(),
            available: z.boolean(),
        }),
    ),
});

/** One stored checkpoint: where a run got to, never the files themselves. */
export const agentJobCheckpointSchema = z.object({
    id: z.string(),
    jobId: z.string(),
    step: z.number(),
    /** Snapshot metadata (paths, hashes, counters); no file contents. */
    state: z.record(z.string(), z.unknown()),
    /** What the agent was doing, for a person reading the list. */
    summary: z.string().optional(),
    /** Repository-relative files the run had changed by then. */
    changedFiles: z.array(z.string()).optional(),
    createdAt: z.string(),
});

/**
 * What the configured runtime can really do. False is a fact, not a promise to add it: `unavailable` says why.
 * Pause is a control-plane request the worker acts on between tool calls; a checkpoint can be continued from.
 */
export const agentRuntimeCapabilitiesSchema = z.object({
    runtime: z.string(),
    docker: z.boolean(),
    git: z.boolean(),
    shell: z.boolean(),
    browser: z.boolean(),
    lsp: z.boolean(),
    mcp: z.boolean(),
    steering: z.boolean(),
    pause: z.boolean(),
    checkpoints: z.boolean(),
    /** Not implemented; listed so the dashboard can show them as unavailable. */
    canary: z.boolean(),
    warmPool: z.boolean(),
    draining: z.boolean(),
    kubernetes: z.boolean(),
    ssh: z.boolean(),
    /** No test clock or deterministic replay of model calls. */
    deterministicClock: z.boolean(),
    detail: z.string().optional(),
    /** Why a false feature is false. */
    unavailable: z.record(z.string(), z.string()),
});

