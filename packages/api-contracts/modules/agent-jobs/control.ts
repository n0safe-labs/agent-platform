import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentJobCheckpointSchema, agentJobDetailSchema } from './schemas';

export const agentJobSetPriorityInput = z.object({
    jobId: z.string().uuid(),
    /** Higher is claimed first; ties run oldest first. */
    priority: z.coerce.number().int().min(-1000).max(1000),
});

export const agentJobSetPriorityContract = oc
    .route({
        method: 'POST',
        path: '/set-priority',
        summary: 'Set a job scheduling priority (higher runs first)',
    })
    .input(agentJobSetPriorityInput)
    .output(z.object({ job: agentJobDetailSchema }));

export const agentJobPauseInput = z.object({
    jobId: z.string().uuid(),
    reason: z.string().trim().max(500).optional(),
});

export const agentJobPauseContract = oc
    .route({
        method: 'POST',
        path: '/pause',
        summary: 'Pause a job: a queued job is not claimed; a running agent stops between tool calls',
    })
    .input(agentJobPauseInput)
    .output(z.object({ job: agentJobDetailSchema }));

export const agentJobResumeContract = oc
    .route({
        method: 'POST',
        path: '/resume',
        summary: 'Clear a pause (a paused agent continues its turn; a queued job is claimable again)',
    })
    .input(z.object({ jobId: z.string().uuid() }))
    .output(z.object({ job: agentJobDetailSchema }));

/** Continue a finished run from one of its stored checkpoints; the earlier conversation comes back, files do not. */
export const agentJobResumeFromCheckpointSchema = z.object({
    checkpointId: z.string().uuid(),
});

export const agentJobSteerInput = z.object({
    jobId: z.string().uuid(),
    /** What to tell the running agent; it hears it on its next coordination read. */
    text: z.string().trim().min(1).max(1000),
    kind: z.enum(['note', 'question', 'warning']).optional(),
});

export const agentJobSteerContract = oc
    .route({
        method: 'POST',
        path: '/steer',
        summary: 'Send a coordination note to a non-terminal job',
    })
    .input(agentJobSteerInput)
    .output(z.object({ job: agentJobDetailSchema }));

export const agentJobReplayInput = z.object({
    jobId: z.string().uuid(),
    /** Extra instruction for the new run. */
    note: z.string().trim().max(4000).optional(),
    /** Continue from a stored checkpoint of this job instead of starting from the task again. */
    resumeFromCheckpoint: agentJobResumeFromCheckpointSchema.optional(),
});

export const agentJobReplayOutput = z.object({
    job: agentJobDetailSchema,
    created: z.boolean(),
});

/** A replay starts a NEW job from the same task and policy. It does not restore the previous filesystem. */
export const agentJobReplayContract = oc
    .route({
        method: 'POST',
        path: '/replay',
        summary: 'Replay a finished job from its task and policy (no filesystem restore)',
    })
    .input(agentJobReplayInput)
    .output(agentJobReplayOutput);

export const agentJobCheckpointsContract = oc
    .route({
        method: 'GET',
        path: '/checkpoints',
        summary: 'List the checkpoint metadata recorded for a job',
    })
    .input(z.object({ jobId: z.string().uuid() }))
    .output(z.object({ checkpoints: z.array(agentJobCheckpointSchema) }));
