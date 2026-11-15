import { oc } from '@orpc/contract';
import { z } from 'zod';

/** A workflow run is a stored document; the view stays loose so the UI can evolve without a breaking contract. */
const runView = z.record(z.string(), z.unknown());

/** One line of the run's bounded event log; `after` pages forward by `seq`. */
export const workflowRunEventSchema = z.object({
    seq: z.number().int().min(1),
    type: z.string(),
    message: z.string(),
    stepId: z.string().nullable(),
    at: z.string(),
    payload: z.record(z.string(), z.unknown()).optional(),
});
export type WorkflowRunEventView = z.infer<typeof workflowRunEventSchema>;

export const workflowRunsContract = oc.tag('Workflow runs').prefix('/workflow-runs').router({
    start: oc
        .route({ method: 'POST', path: '/start', summary: 'Start a stored workflow document as a durable run' })
        .input(
            z.object({
                workflow: z.object({ scope: z.string().max(200).optional(), key: z.string().trim().min(1).max(120), version: z.coerce.number().int().min(1).optional() }),
                inputs: z.record(z.string(), z.unknown()).optional(),
                trigger: z.record(z.string(), z.unknown()).optional(),
                source: z.record(z.string(), z.unknown()).nullable().optional(),
                runScope: z.string().max(200).optional(),
            }),
        )
        .output(z.object({ run: runView })),
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Workflow runs, optionally one document scope' })
        .input(z.object({ runScope: z.string().max(200).optional() }))
        .output(z.object({ runs: z.array(runView) })),
    get: oc
        .route({ method: 'GET', path: '/get', summary: 'One workflow run' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200) }))
        .output(z.object({ run: runView })),
    events: oc
        .route({ method: 'GET', path: '/events', summary: 'The run event log, newest last, optionally after a sequence number' })
        .input(
            z.object({
                runScope: z.string().max(200),
                runId: z.string().max(200),
                after: z.coerce.number().int().min(0).default(0),
                limit: z.coerce.number().int().min(1).max(500).default(200),
            }),
        )
        .output(z.object({ events: z.array(workflowRunEventSchema), nextAfter: z.number().int().min(0), hasMore: z.boolean() })),
    tick: oc
        .route({ method: 'POST', path: '/tick', summary: 'Poll child jobs and advance a run now' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200) }))
        .output(z.object({ run: runView })),
    decide: oc
        .route({ method: 'POST', path: '/decide', summary: 'Approve or reject a waiting step' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200), stepId: z.string().max(120), decision: z.enum(['approve', 'reject']), role: z.string().max(80).optional(), comment: z.string().max(1000).optional() }))
        .output(z.object({ run: runView })),
    pause: oc
        .route({ method: 'POST', path: '/pause', summary: 'Pause a workflow run' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200), reason: z.string().max(500).optional() }))
        .output(z.object({ run: runView })),
    resume: oc
        .route({ method: 'POST', path: '/resume', summary: 'Resume a paused workflow run' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200) }))
        .output(z.object({ run: runView })),
    cancel: oc
        .route({ method: 'POST', path: '/cancel', summary: 'Cancel a workflow run and its child jobs' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200), reason: z.string().max(500).optional() }))
        .output(z.object({ run: runView })),
    retry: oc
        .route({ method: 'POST', path: '/retry', summary: 'Re-queue the unfinished steps of a failed run' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200) }))
        .output(z.object({ run: runView })),
    retryStep: oc
        .route({ method: 'POST', path: '/retry-step', summary: 'Retry one failed step of a failed run' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200), stepId: z.string().max(120) }))
        .output(z.object({ run: runView })),
    skipStep: oc
        .route({ method: 'POST', path: '/skip-step', summary: 'Skip one failed step and continue the run' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200), stepId: z.string().max(120), reason: z.string().max(500).optional() }))
        .output(z.object({ run: runView })),
    duplicate: oc
        .route({ method: 'POST', path: '/duplicate', summary: 'Create a new workflow document from the spec a run is pinned to' })
        .input(z.object({ runScope: z.string().max(200), runId: z.string().max(200), scope: z.string().max(200), key: z.string().trim().min(1).max(120), name: z.string().trim().min(1).max(200).optional() }))
        .output(z.object({ workflow: z.object({ scope: z.string(), key: z.string(), version: z.number() }) })),
});
