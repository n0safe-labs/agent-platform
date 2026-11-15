import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentJobDetailSchema } from './schemas';
import { agentJobResumeFromCheckpointSchema } from './control';

export const agentJobCancelInput = z.object({
    jobId: z.string().uuid(),
    reason: z.string().max(500).optional(),
});

export const agentJobCancelOutput = z.object({
    job: agentJobDetailSchema,
});

export const agentJobCancelContract = oc
    .route({
        method: 'POST',
        path: '/cancel',
        summary: 'Request cancellation of a running agent job',
    })
    .input(agentJobCancelInput)
    .output(agentJobCancelOutput);

export const agentJobRetryInput = z.object({
    jobId: z.string().uuid(),
    /** Feedback on the previous attempt ("use the other API"): the new run is told it. */
    note: z.string().trim().max(4000).optional(),
    /** For this run only, whatever the project says. */
    autonomy: z.enum(['interactive', 'autonomous']).optional(),
    /** Continue from a stored checkpoint of this job instead of starting from the task again. */
    resumeFromCheckpoint: agentJobResumeFromCheckpointSchema.optional(),
});

export const agentJobRetryOutput = z.object({
    job: agentJobDetailSchema,
});

export const agentJobRetryContract = oc
    .route({
        method: 'POST',
        path: '/retry',
        summary: 'Retry an eligible finished agent job',
    })
    .input(agentJobRetryInput)
    .output(agentJobRetryOutput);

export const agentJobAnswerInput = z
    .object({
        jobId: z.string().uuid(),
        /** Free text. Always accepted; for a guided form it answers everything in the person's own words. */
        answer: z.string().max(10000).optional(),
        /** The answers to a guided form, by question id. Validated by the API against the form the agent asked. */
        answers: z.record(z.string().max(40), z.unknown()).optional(),
    })
    .refine((input) => (input.answer?.trim().length ?? 0) > 0 || (input.answers && Object.keys(input.answers).length > 0), { message: 'Answer the agent (text or the form)' });

export const agentJobAnswerOutput = z.object({
    job: agentJobDetailSchema,
});

export const agentJobAnswerContract = oc
    .route({
        method: 'POST',
        path: '/answer',
        summary: 'Answer an agent job that is waiting for more information',
    })
    .input(agentJobAnswerInput)
    .output(agentJobAnswerOutput);
