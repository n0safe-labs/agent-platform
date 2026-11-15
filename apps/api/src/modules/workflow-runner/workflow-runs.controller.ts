import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { workflowRunsContract } from '@agent-platform/api-contracts';
import { actorLabel } from '@/core/auth/principal';
import { WorkflowRunnerService } from './workflow-runner.service';
import type { StartWorkflowInput, WorkflowRunState, WorkflowSourceEvent } from './workflow-runner.types';

const view = (run: WorkflowRunState): Record<string, unknown> => run as unknown as Record<string, unknown>;

/** Start, inspect, approve and control durable workflow runs from the dashboard. */
@Controller()
export class WorkflowRunsController {
    constructor(private readonly runner: WorkflowRunnerService) {}

    @Implement(workflowRunsContract.start)
    start() {
        return implement(workflowRunsContract.start).handler(async ({ input }) => {
            const run = await this.runner.start({
                workflow: input.workflow,
                inputs: input.inputs ?? {},
                ...(input.trigger ? { trigger: input.trigger as StartWorkflowInput['trigger'] } : {}),
                ...(input.source ? { source: input.source as unknown as WorkflowSourceEvent } : {}),
                actor: actorLabel(),
                ...(input.runScope ? { runScope: input.runScope } : {}),
            });
            return { run: view(run) };
        });
    }

    @Implement(workflowRunsContract.list)
    list() {
        return implement(workflowRunsContract.list).handler(async ({ input }) => ({ runs: (await this.runner.listRuns(input.runScope)).map(view) }));
    }

    @Implement(workflowRunsContract.get)
    get() {
        return implement(workflowRunsContract.get).handler(async ({ input }) => ({ run: view(await this.runner.getRun(input.runScope, input.runId)) }));
    }

    @Implement(workflowRunsContract.events)
    events() {
        return implement(workflowRunsContract.events).handler(async ({ input }) => {
            const page = await this.runner.listEvents(input.runScope, input.runId, input.after, input.limit);
            return { events: page.events, nextAfter: page.nextAfter, hasMore: page.hasMore };
        });
    }

    @Implement(workflowRunsContract.tick)
    tick() {
        return implement(workflowRunsContract.tick).handler(async ({ input }) => ({ run: view(await this.runner.tick(input.runScope, input.runId)) }));
    }

    @Implement(workflowRunsContract.decide)
    decide() {
        return implement(workflowRunsContract.decide).handler(async ({ input }) => {
            const run = await this.runner.decideApproval(input.runScope, input.runId, input.stepId, {
                actor: actorLabel(),
                decision: input.decision,
                role: input.role ?? null,
                comment: input.comment ?? null,
            });
            return { run: view(run) };
        });
    }

    @Implement(workflowRunsContract.pause)
    pause() {
        return implement(workflowRunsContract.pause).handler(async ({ input }) => ({ run: view(await this.runner.pause(input.runScope, input.runId, input.reason ?? null, actorLabel())) }));
    }

    @Implement(workflowRunsContract.resume)
    resume() {
        return implement(workflowRunsContract.resume).handler(async ({ input }) => ({ run: view(await this.runner.resume(input.runScope, input.runId, actorLabel())) }));
    }

    @Implement(workflowRunsContract.cancel)
    cancel() {
        return implement(workflowRunsContract.cancel).handler(async ({ input }) => ({ run: view(await this.runner.cancel(input.runScope, input.runId, input.reason ?? null, actorLabel())) }));
    }

    @Implement(workflowRunsContract.retry)
    retry() {
        return implement(workflowRunsContract.retry).handler(async ({ input }) => ({ run: view(await this.runner.retry(input.runScope, input.runId, actorLabel())) }));
    }

    @Implement(workflowRunsContract.retryStep)
    retryStep() {
        return implement(workflowRunsContract.retryStep).handler(async ({ input }) => ({ run: view(await this.runner.retryStep(input.runScope, input.runId, input.stepId, actorLabel())) }));
    }

    @Implement(workflowRunsContract.skipStep)
    skipStep() {
        return implement(workflowRunsContract.skipStep).handler(async ({ input }) => ({ run: view(await this.runner.skipStep(input.runScope, input.runId, input.stepId, input.reason ?? null, actorLabel())) }));
    }

    @Implement(workflowRunsContract.duplicate)
    duplicate() {
        return implement(workflowRunsContract.duplicate).handler(async ({ input }) => {
            const document = await this.runner.duplicate(input.runScope, input.runId, { scope: input.scope, key: input.key, name: input.name });
            return { workflow: { scope: document.scope, key: document.key, version: document.version } };
        });
    }
}
