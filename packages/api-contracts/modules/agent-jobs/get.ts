import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentJobDetailSchema } from './schemas';

export const agentJobGetInput = z.object({
    jobId: z.string().uuid(),
});

export const agentJobGetOutput = z.object({
    job: agentJobDetailSchema,
});

export const agentJobGetContract = oc
    .route({
        method: 'GET',
        path: '/get',
        summary: 'Retrieve a single agent job and its current state',
    })
    .input(agentJobGetInput)
    .output(agentJobGetOutput);

/** The sub-agents a job started (one level: a sub-agent cannot start others), newest last, plus the parent when it is one. */
export const agentJobChildrenContract = oc
    .route({
        method: 'GET',
        path: '/children',
        summary: "A job's sub-agents (and its parent, when it is a sub-agent)",
    })
    .input(agentJobGetInput)
    .output(
        z.object({
            children: z.array(agentJobDetailSchema),
            parent: agentJobDetailSchema.nullable(),
        }),
    );
