import { oc } from '@orpc/contract';
import { z } from 'zod';
import {
    agentJobStateSchema,
    agentJobTriggerSchema,
    agentJobSummarySchema,
} from './schemas';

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
});

export const agentJobListContract = oc
    .route({
        method: 'GET',
        path: '/list',
        summary: 'List agent jobs with filters and pagination',
    })
    .input(agentJobListInput)
    .output(agentJobListOutput);
