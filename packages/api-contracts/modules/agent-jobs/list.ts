import { oc } from '@orpc/contract';
import { z } from 'zod';
import {
    agentJobStateSchema,
    agentJobTriggerSchema,
    agentJobSummarySchema,
} from './schemas';

/** What the queue view was computed from, so the client can say where its estimate came from. */
export const agentJobQueueSummarySchema = z.object({
    /** Median duration of the recent successful runs, or null when none is known yet. */
    observedMedianDurationMs: z.number().nullable(),
    activeCount: z.number().int().nonnegative(),
    queuedCount: z.number().int().nonnegative(),
    /** Slots the queue drains through (global max minus what is running), never below 1. */
    freeSlots: z.number().int().nonnegative(),
    generatedAt: z.string(),
});

export type AgentJobQueueSummary = z.infer<typeof agentJobQueueSummarySchema>;

export const agentJobListInput = z.object({
    repositoryFullName: z.string().optional(),
    projectId: z.string().uuid().optional(),
    issueNumber: z.coerce.number().int().positive().optional(),
    /** Free text over the title, source ref and repository. */
    query: z.string().trim().max(120).optional(),
    /** Only jobs the assistant started from this conversation. */
    conversationId: z.string().optional(),
    state: agentJobStateSchema.optional(),
    trigger: agentJobTriggerSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
    sortBy: z.enum(['createdAt', 'updatedAt', 'startedAt', 'finishedAt']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

export const agentJobListOutput = z.object({
    jobs: z.array(agentJobSummarySchema),
    total: z.number(),
    limit: z.number(),
    offset: z.number(),
    hasMore: z.boolean(),
    /** Present when the request asked for the queue (queued jobs): where those positions came from. */
    queue: agentJobQueueSummarySchema.optional(),
});

export const agentJobListContract = oc
    .route({
        method: 'GET',
        path: '/list',
        summary: 'List agent jobs with filters and pagination',
    })
    .input(agentJobListInput)
    .output(agentJobListOutput);
