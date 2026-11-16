import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * The global orchestrator and the shared memory: what every agent is doing right now, what was said between them, what the
 * orchestrator noticed and did, and what the platform remembers between runs.
 * Routes: /orchestrator/*
 */
export const orchestratorModeSchema = z.enum(['off', 'advise', 'act']);

export const activeWorkSchema = z.object({
    jobId: z.string(),
    ref: z.string(),
    title: z.string(),
    state: z.string(),
    repository: z.string(),
    project: z.string(),
    /** Files it has really changed. */
    touched: z.array(z.string()),
    /** Files it said it would change. */
    claimed: z.array(z.string()),
    parentJobId: z.string().nullable(),
    startedAt: z.string().nullable(),
});

export const agentMessageViewSchema = z.object({
    id: z.string(),
    at: z.string(),
    source: z.string(),
    kind: z.string(),
    fromJobId: z.string().nullable(),
    toJobId: z.string().nullable(),
    scope: z.string(),
    body: z.string(),
});

export const orchestratorLogSchema = z.object({
    id: z.string(),
    at: z.string(),
    level: z.string(),
    kind: z.string(),
    message: z.string(),
    jobIds: z.array(z.string()),
});

export const memoryKindSchema = z.enum(['fact', 'decision', 'convention', 'pitfall', 'howto']);

export const memorySchema = z.object({
    id: z.string(),
    /** `global`, `<platform>:<project>` or `repo:<platform>:<owner/name>`. */
    scope: z.string(),
    kind: z.string(),
    title: z.string(),
    body: z.string(),
    /** The tags a person wrote; the reserved feedback/archive tags are not reported here. */
    tags: z.array(z.string()),
    author: z.string(),
    sourceJobId: z.string().nullable(),
    pinned: z.boolean(),
    uses: z.number(),
    /** How many people voted the memory helpful / harmful. */
    helpful: z.number(),
    harmful: z.number(),
    /** Archived memories are kept but no longer offered to runs. */
    archived: z.boolean(),
    /** The Project note this memory was promoted into, or null. */
    promotedDocId: z.string().nullable(),
    expiresAt: z.string().nullable(),
    updatedAt: z.string(),
});

/** The filters the memory list, the cleanup suggestions and the CSV export share. */
const memoryFilter = z.object({
    scope: z.string().max(200).optional(),
    kind: memoryKindSchema.optional(),
    used: z.enum(['used', 'unused']).optional(),
    archived: z.enum(['include', 'only', 'exclude']).default('exclude'),
});

export const memoryConflictSchema = z.object({
    aId: z.string(),
    bId: z.string(),
    aTitle: z.string(),
    bTitle: z.string(),
    scope: z.string(),
    /** `duplicate` says the same thing; `contradiction` says the opposite. */
    kind: z.enum(['duplicate', 'contradiction']),
    score: z.number(),
    reason: z.string(),
    suggestedMerge: z.object({ scope: z.string(), kind: z.string(), title: z.string(), body: z.string(), tags: z.array(z.string()), pinned: z.boolean() }),
});

export const memoryCleanupSchema = z.object({
    candidates: z.array(
        z.object({
            id: z.string(),
            title: z.string(),
            scope: z.string(),
            uses: z.number(),
            reasons: z.array(z.enum(['duplicate', 'stale', 'low-value'])),
            detail: z.array(z.string()),
        }),
    ),
    counts: z.object({ duplicate: z.number(), stale: z.number(), 'low-value': z.number(), total: z.number() }),
});

const memoryInput = z.object({
    scope: z.string().trim().min(1).max(200).default('global'),
    kind: memoryKindSchema.default('fact'),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(1500),
    tags: z.array(z.string().trim().max(40)).max(6).default([]),
    pinned: z.boolean().default(false),
});

export const orchestratorContract = oc.tag('Orchestrator').prefix('/orchestrator').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Mode, every active job, recent messages and what the orchestrator did' })
        .input(z.object({}))
        .output(z.object({ mode: orchestratorModeSchema, active: z.array(activeWorkSchema), messages: z.array(agentMessageViewSchema), log: z.array(orchestratorLogSchema) })),
    setMode: oc
        .route({ method: 'POST', path: '/mode', summary: 'How far the orchestrator may go: off, advise or act' })
        .input(z.object({ mode: orchestratorModeSchema }))
        .output(z.object({ mode: orchestratorModeSchema })),
    say: oc
        .route({ method: 'POST', path: '/say', summary: 'Write to one agent, or to every agent of a project' })
        .input(z.object({ jobId: z.string().uuid().optional(), scope: z.string().max(200).default(''), kind: z.enum(['note', 'question', 'warning']).default('note'), body: z.string().trim().min(1).max(1000) }))
        .output(z.object({ sent: z.boolean() })),
    memories: oc
        .route({ method: 'GET', path: '/memories', summary: 'What the platform remembers between runs' })
        .input(memoryFilter)
        .output(z.object({ memories: z.array(memorySchema) })),
    createMemory: oc
        .route({ method: 'POST', path: '/memories/create', summary: 'Add a memory' })
        .input(memoryInput)
        .output(z.object({ memory: memorySchema })),
    updateMemory: oc
        .route({ method: 'POST', path: '/memories/update', summary: 'Edit or pin a memory' })
        .input(memoryInput.partial().extend({ id: z.string() }))
        .output(z.object({ memory: memorySchema })),
    removeMemory: oc
        .route({ method: 'POST', path: '/memories/remove', summary: 'Forget a memory' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    memoryFeedback: oc
        .route({ method: 'POST', path: '/memories/feedback', summary: 'Vote a memory helpful or harmful' })
        .input(z.object({ id: z.string(), vote: z.enum(['helpful', 'harmful']) }))
        .output(z.object({ memory: memorySchema })),
    archiveMemories: oc
        .route({ method: 'POST', path: '/memories/archive', summary: 'Archive memories so runs are no longer offered them' })
        .input(z.object({ ids: z.array(z.string()).min(1).max(200) }))
        .output(z.object({ archived: z.number() })),
    restoreMemories: oc
        .route({ method: 'POST', path: '/memories/restore', summary: 'Restore archived memories' })
        .input(z.object({ ids: z.array(z.string()).min(1).max(200) }))
        .output(z.object({ restored: z.number() })),
    memoryConflicts: oc
        .route({ method: 'GET', path: '/memories/conflicts', summary: 'Duplicates and contradictions, with a suggested merge' })
        .input(z.object({ scope: z.string().max(200).optional() }))
        .output(z.object({ pairs: z.array(memoryConflictSchema) })),
    memoryCleanup: oc
        .route({ method: 'GET', path: '/memories/cleanup', summary: 'Memories worth archiving: duplicates, stale and low-value' })
        .input(z.object({}))
        .output(memoryCleanupSchema),
    exportMemories: oc
        .route({ method: 'GET', path: '/memories/export', summary: 'Every memory matching the filters, as CSV' })
        .input(memoryFilter)
        .output(z.object({ filename: z.string(), csv: z.string() })),
});
