import { oc } from '@orpc/contract';
import { z } from 'zod';

export const agentJobHandoffInput = z.object({
    /** The investigator job whose summary is handed over, or the failed job to fix. */
    jobId: z.string().uuid(),
});

export const agentJobHandoffOutput = z.object({
    jobId: z.string(),
    /** False when a fixer already exists for this source job: one fixer per job. */
    created: z.boolean(),
});

/** One fixer per source job, so a repeated click returns the job already created. */
export const handoffIdempotencyKey = (jobId: string): string => `handoff:${jobId}`;

export const agentJobHandoffContract = oc
    .route({
        method: 'POST',
        path: '/handoff',
        summary: 'Hand an investigation summary or a failure to a fixer job',
    })
    .input(agentJobHandoffInput)
    .output(agentJobHandoffOutput);
