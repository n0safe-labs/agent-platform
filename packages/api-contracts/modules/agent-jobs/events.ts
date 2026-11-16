import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentJobEventSchema } from './schemas';

export const agentJobEventsInput = z.object({
    jobId: z.string().uuid(),
    /** Return events strictly after this sequence (streaming cursor). */
    afterSeq: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(5000).default(200),
    /** With no cursor: return the NEWEST `limit` events (oldest first), not the oldest. A page of a long job. */
    tail: z.coerce.boolean().optional(),
});

export const agentJobEventsOutput = z.object({
    events: z.array(agentJobEventSchema),
    lastSeq: z.number(),
});

export const agentJobEventsContract = oc
    .route({
        method: 'GET',
        path: '/events',
        summary: 'Retrieve a job event history (cursor based, for polling and recovery)',
    })
    .input(agentJobEventsInput)
    .output(agentJobEventsOutput);
