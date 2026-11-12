import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentRoleSchema, agentTargetTypeSchema } from './schemas';

export const agentJobSpawnInput = z.object({
    /** Parent job that is delegating work. */
    parentJobId: z.string().uuid(),
    repositoryFullName: z.string().min(3),
    issueNumber: z.coerce.number().int().positive(),
    targetType: agentTargetTypeSchema.default('issue'),
    role: agentRoleSchema.optional(),
    prompt: z.string().max(20000).optional(),
    title: z.string().max(500).optional(),
});

export const agentJobSpawnOutput = z.object({
    /** The child job, or null when the parent is at its sub-agent limit. */
    job: z.unknown().nullable(),
    spawned: z.boolean(),
    reason: z.string().optional(),
});

export const agentJobSpawnContract = oc
    .route({
        method: 'POST',
        path: '/spawn',
        summary: 'Spawn a sub-agent job delegated by a parent job',
    })
    .input(agentJobSpawnInput)
    .output(agentJobSpawnOutput);
