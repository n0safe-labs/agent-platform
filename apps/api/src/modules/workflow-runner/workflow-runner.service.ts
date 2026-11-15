import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { slaStatus, validateWorkflow } from '@agent-platform/api-contracts';
import type { SlaStatus, WorkflowStep } from '@agent-platform/api-contracts';
import { AgentJobsService, type CreateAgentJobInput } from '@/modules/agent-jobs/services/agent-jobs.service';
import { isAgentRole } from '@/modules/agent-jobs/utils/roles';
import { DocumentsService, type DocumentView } from '@/modules/documents/documents.service';
import {
    agentTriggerFor,
    appendEvent,
    applyAction,
    applyInstanceResult,
    applySla,
    cancelRun,
    createRunState,
    decideApproval as applyApprovalDecision,
    inputProblems,
    isTerminalRunStatus,
    isTerminalStepStatus,
    parseWorkflowSpec,
    pauseRun,
    planNextAction,
    recordCheckResult,
    resolveInputs,
    resumeRun,
    retryFailedRun,
    retryStep as applyStepRetry,
    settleRun,
    skipStep as applyStepSkip,
    subRunId,
    subWorkflowRef,
} from './workflow-runner.plan';
import {
    RUN_EVENT_LIMIT,
    WORKFLOW_KIND,
    WORKFLOW_RUN_KIND,
    type ApprovalDecisionInput,
    type ChildJobEvent,
    type StartWorkflowInput,
    type WorkflowRunState,
    type WorkflowSourceEvent,
    type WorkflowStepInstanceState,
} from './workflow-runner.types';

const AGENT_STEP_KINDS = new Set(['agent', 'check', 'compensation']);
const TERMINAL_JOB_STATES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT']);
const DRIVE_MARGIN = 100;

/**
 * Executes a stored `workflow` document as durable state in a `workflow-run` document.
 *
 * The workflow document is read once, at start, and its exact version and data are pinned into the run; editing the
 * workflow later never changes a run in flight. Every step that starts becomes an ordinary `AgentJobsService` child
 * job (or a nested workflow run, for a `metadata.subWorkflows` step), so workers, cancellation and events keep their
 * normal behaviour.
 */
@Injectable()
export class WorkflowRunnerService {
    private readonly logger = new Logger(WorkflowRunnerService.name);

    constructor(
        private readonly documents: DocumentsService,
        private readonly jobs: AgentJobsService,
    ) {}

    // --- lifecycle --------------------------------------------------------------

    async start(input: StartWorkflowInput): Promise<WorkflowRunState> {
        const workflowScope = scopeOf(input.workflow.scope);
        const runScope = scopeOf(input.runScope ?? workflowScope);
        if (input.runId) {
            const existing = await this.tryGetRun(runScope, input.runId);
            if (existing) return existing;
        }

        const document = await this.documents.get(WORKFLOW_KIND, workflowScope, input.workflow.key, input.workflow.version);
        const { spec, issues } = parseWorkflowSpec(document.data);
        if (!spec) throw new BadRequestException(`Invalid workflow "${input.workflow.key}": ${issues.slice(0, 5).join('; ')}`);

        const validation = validateWorkflow(spec);
        if (!validation.valid) {
            throw new BadRequestException(
                `Workflow "${input.workflow.key}" cannot run: ${validation.errors
                    .slice(0, 5)
                    .map((issue) => issue.message)
                    .join('; ')}`,
            );
        }

        const resolved = resolveInputs(spec, input.inputs ?? {});
        const problems = inputProblems(spec, resolved);
        if (problems.length > 0) throw new BadRequestException(`Invalid workflow inputs: ${problems.slice(0, 5).join('; ')}`);

        const source = input.source ?? null;
        if (!source && spec.steps.some((step) => AGENT_STEP_KINDS.has(step.kind))) {
            throw new BadRequestException('This workflow starts agent jobs: provide a source event with sourcePlugin and repositoryFullName');
        }
        if (source) assertSource(source);

        const now = new Date();
        const run = createRunState({
            id: input.runId ?? `wf-run-${randomUUID()}`,
            runScope,
            workflow: {
                key: document.key,
                scope: document.scope,
                version: document.version,
                specId: spec.id,
                specVersion: spec.version,
                name: spec.name,
            },
            spec,
            trigger: input.trigger ?? spec.trigger,
            source,
            inputs: resolved,
            actor: input.actor ?? null,
            parent: input.parent ?? null,
            now,
        });
        appendEvent(run, {
            type: 'run.started',
            message: `Workflow "${spec.name}" v${spec.version} started (document v${document.version}, trigger ${run.trigger.kind})`,
            payload: { trigger: run.trigger.kind, parentRunId: run.parent?.runId ?? null },
        }, now);
        await this.save(run);
        return await this.drive(run, now);
    }

    async getRun(runScope: string, runId: string): Promise<WorkflowRunState> {
        const document = await this.documents.get(WORKFLOW_RUN_KIND, scopeOf(runScope), runId);
        return this.stateFromDocument(document);
    }

    async listRuns(runScope?: string): Promise<WorkflowRunState[]> {
        const documents = await this.documents.list(WORKFLOW_RUN_KIND, runScope?.trim() || undefined);
        const runs: WorkflowRunState[] = [];
        for (const document of documents) {
            try {
                runs.push(this.stateFromDocument(document));
            } catch (error) {
                this.logger.warn(`Ignoring unreadable workflow run ${document.scope}/${document.key}: ${messageOf(error)}`);
            }
        }
        return runs;
    }

    /** One page of the bounded event log. `after` pages forward; the store keeps the newest 500 events per run. */
    async listEvents(
        runScope: string,
        runId: string,
        after = 0,
        limit = RUN_EVENT_LIMIT,
    ): Promise<{ events: WorkflowRunState['events']; nextAfter: number; hasMore: boolean }> {
        const run = await this.getRun(runScope, runId);
        const pending = run.events.filter((event) => event.seq > after);
        const events = pending.slice(0, limit);
        return {
            events,
            nextAfter: events.at(-1)?.seq ?? after,
            hasMore: pending.length > events.length,
        };
    }

    /** Makes progress that needs no child-state refresh: due retries, newly ready steps, SLA evaluation. */
    async advance(runScope: string, runId: string, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        return await this.drive(run, now);
    }

    /** Refreshes every active child job (and nested run), then advances. This is the polling method. */
    async poll(runScope: string, runId: string, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        await this.refreshChildren(run, now);
        return await this.drive(run, now);
    }

    /** Alias for schedulers: one due run per tick. */
    async tick(runScope: string, runId: string, now: Date = new Date()): Promise<WorkflowRunState> {
        return await this.poll(runScope, runId, now);
    }

    async deadline(runScope: string, runId: string, now: Date = new Date()): Promise<SlaStatus | null> {
        const run = await this.getRun(runScope, runId);
        return run.spec.sla ? slaStatus(run.spec, run.startedAt, now) : null;
    }

    // --- child reports ----------------------------------------------------------

    /** Applies one child job event the caller already associated with a run. */
    async onJobEvent(runScope: string, runId: string, event: ChildJobEvent, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        this.applyChildEvent(run, event, now);
        return await this.drive(run, now);
    }

    /**
     * Finds the owning run by child job id and applies the event. O(open runs) because a job does not carry a run id;
     * the list is capped at 500 current runs by the document store.
     */
    async handleChildEvent(event: ChildJobEvent, runScope?: string, now: Date = new Date()): Promise<WorkflowRunState | null> {
        const documents = await this.documents.list(WORKFLOW_RUN_KIND, runScope?.trim() || undefined);
        for (const document of documents) {
            let run: WorkflowRunState;
            try {
                run = this.stateFromDocument(document);
            } catch {
                continue;
            }
            if (isTerminalRunStatus(run.status)) continue;
            if (!instancesOf(run).some(({ instance }) => instance.jobId === event.jobId)) continue;
            this.applyChildEvent(run, event, now);
            return await this.drive(run, now);
        }
        return null;
    }

    // --- operator controls ------------------------------------------------------

    async decideApproval(
        runScope: string,
        runId: string,
        stepId: string,
        input: ApprovalDecisionInput,
        now: Date = new Date(),
    ): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        if (isTerminalRunStatus(run.status)) throw new BadRequestException(`Run ${runId} is already ${run.status}`);
        const outcome = applyApprovalDecision(run, run.spec, stepId, input, now);
        if (!outcome.ok) throw new BadRequestException(outcome.reason);
        if (!outcome.changed) return run;
        return await this.drive(run, now);
    }

    async recordCheck(
        runScope: string,
        runId: string,
        stepId: string,
        passed: boolean,
        detail: Record<string, unknown> | null = null,
        now: Date = new Date(),
    ): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        if (isTerminalRunStatus(run.status)) throw new BadRequestException(`Run ${runId} is already ${run.status}`);
        const definition = run.spec.steps.find((step) => step.id === stepId);
        if (!definition) throw new BadRequestException(`Unknown step "${stepId}"`);
        if (definition.dependsOn.some((id) => !isTerminalStepStatus(run.steps[id]?.status ?? 'pending'))) {
            throw new BadRequestException(`Step "${stepId}" cannot report a result before its dependencies finish`);
        }
        const jobIds = run.steps[stepId]?.instances
            .map((instance) => instance.jobId)
            .filter((id): id is string => Boolean(id)) ?? [];
        const outcome = recordCheckResult(run, run.spec, stepId, passed, detail, now);
        if (!outcome.ok) throw new BadRequestException(outcome.reason);
        if (!outcome.changed) return run;
        await this.cancelJobs(jobIds, `Automatic check "${stepId}" reported a result`, run.actor);
        return await this.drive(run, now);
    }

    async pause(runScope: string, runId: string, reason: string | null = null, actor: string | null = null, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        if (run.status === 'paused') return run;
        if (!pauseRun(run, reason, actor, now)) throw new BadRequestException(`Run ${runId} cannot be paused while ${run.status}`);
        await this.save(run);
        return run;
    }

    async resume(runScope: string, runId: string, actor: string | null = null, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        if (run.status !== 'paused') return run;
        resumeRun(run, actor, now);
        return await this.drive(run, now);
    }

    /** Re-queues the steps a failed (or timed-out) run did not finish and lets the normal driver advance them. */
    async retry(runScope: string, runId: string, actor: string | null = null, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        const outcome = retryFailedRun(run, run.spec, actor, now);
        if (!outcome.ok) throw new BadRequestException(outcome.reason);
        await this.save(run);
        return await this.drive(run, now);
    }

    /** Re-queues ONE failed step of a failed run; the other steps keep their state. */
    async retryStep(runScope: string, runId: string, stepId: string, actor: string | null = null, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        const outcome = applyStepRetry(run, run.spec, stepId, actor, now);
        if (!outcome.ok) throw new BadRequestException(outcome.reason);
        await this.save(run);
        return await this.drive(run, now);
    }

    /** Marks one failed step skipped with the operator's reason and lets the driver continue. */
    async skipStep(runScope: string, runId: string, stepId: string, reason: string | null = null, actor: string | null = null, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        const outcome = applyStepSkip(run, run.spec, stepId, reason, actor, now);
        if (!outcome.ok) throw new BadRequestException(outcome.reason);
        await this.save(run);
        return await this.drive(run, now);
    }

    /** Stores the run's pinned spec as a new workflow document under a new key. */
    async duplicate(
        runScope: string,
        runId: string,
        target: { scope: string; key: string; name?: string },
    ): Promise<DocumentView> {
        const run = await this.getRun(runScope, runId);
        const scope = scopeOf(target.scope);
        const key = target.key.trim();
        const name = target.name?.trim();
        const data = { ...run.spec, ...(name ? { name } : {}) } as unknown as Record<string, unknown>;
        const { spec, issues } = parseWorkflowSpec(data);
        if (!spec) throw new BadRequestException(`Invalid workflow: ${issues.slice(0, 5).join('; ')}`);
        if (await this.workflowExists(scope, key)) {
            throw new BadRequestException(`A workflow "${key}" already exists in ${scope}`);
        }
        return await this.documents.put(WORKFLOW_KIND, scope, key, data);
    }

    async cancel(runScope: string, runId: string, reason: string | null = null, actor: string | null = null, now: Date = new Date()): Promise<WorkflowRunState> {
        const run = await this.getRun(runScope, runId);
        if (isTerminalRunStatus(run.status)) return run;
        const jobIds = instancesOf(run)
            .map(({ instance }) => instance.jobId)
            .filter((id): id is string => Boolean(id));
        const childRunIds = instancesOf(run)
            .map(({ instance }) => instance.subRunId)
            .filter((id): id is string => Boolean(id));
        cancelRun(run, reason, actor, now);
        await this.cancelJobs(jobIds, reason ?? 'Workflow cancelled', actor);
        for (const childRunId of childRunIds) {
            try {
                await this.cancel(run.runScope, childRunId, reason ?? 'Parent workflow cancelled', actor, now);
            } catch {
                // A child that is already gone (or already terminal) does not block the parent's cancellation.
            }
        }
        run.failureChildrenCancelledAt = now.toISOString();
        await this.save(run);
        return run;
    }

    // --- execution --------------------------------------------------------------

    private async drive(run: WorkflowRunState, now: Date): Promise<WorkflowRunState> {
        const spec = run.spec;
        let budget = spec.steps.length * 12 + DRIVE_MARGIN;

        // A crash between "child created" and "child id saved" leaves an instance without a job id. The idempotency
        // key makes re-creating it return the same job.
        if (run.status !== 'paused' && !isTerminalRunStatus(run.status)) await this.recoverOrphans(run, now);

        while (budget-- > 0) {
            applySla(run, spec, now);
            await this.ensureFailureChildrenCancelled(run, now);
            if (isTerminalRunStatus(run.status) || run.status === 'paused') break;

            const action = planNextAction(spec, run, now);
            if (action.kind === 'none') {
                const wasCompensating = Boolean(run.compensation);
                settleRun(run, spec, now);
                await this.ensureFailureChildrenCancelled(run, now);
                await this.save(run);
                if (!wasCompensating && run.compensation && run.status === 'compensating') continue;
                break;
            }

            applyAction(run, spec, action, now);
            if (action.kind === 'start' || action.kind === 'retry') {
                await this.startInstances(run, action.stepId, action.instances, now);
            }
            settleRun(run, spec, now);
            await this.ensureFailureChildrenCancelled(run, now);
            await this.save(run);
            if (isTerminalRunStatus(run.status)) break;
        }

        settleRun(run, spec, now);
        await this.ensureFailureChildrenCancelled(run, now);
        await this.save(run);
        return run;
    }

    private async ensureFailureChildrenCancelled(run: WorkflowRunState, now: Date): Promise<void> {
        if (!run.failure || run.failureChildrenCancelledAt) return;
        await this.cancelNormalChildren(run, run.failure.message, run.actor, now);
        run.failureChildrenCancelledAt = now.toISOString();
    }

    private async recoverOrphans(run: WorkflowRunState, now: Date): Promise<void> {
        for (const { stepId, step, instance } of instancesOf(run)) {
            if (instance.status !== 'running' || instance.jobId || instance.subRunId) continue;
            try {
                const ref = subWorkflowRef(run.spec, stepId);
                if (ref) await this.startSubWorkflow(run, step, instance, ref, now);
                else await this.startJob(run, step, instance, now);
            } catch (error) {
                applyInstanceResult(run, run.spec, stepId, instance.key, {
                    status: 'failed',
                    failureKind: 'step-failed',
                    message: messageOf(error),
                }, now);
            }
        }
    }

    private async startInstances(
        run: WorkflowRunState,
        stepId: string,
        planned: Array<{ key: string; index: number; value: unknown }>,
        now: Date,
    ): Promise<void> {
        const step = run.spec.steps.find((candidate) => candidate.id === stepId);
        if (!step) return;

        for (const item of planned) {
            const instance = run.steps[stepId]?.instances.find((candidate) => candidate.key === item.key);
            if (!instance) continue;
            try {
                const ref = subWorkflowRef(run.spec, stepId);
                if (ref) await this.startSubWorkflow(run, step, instance, ref, now);
                else await this.startJob(run, step, instance, now);
            } catch (error) {
                applyInstanceResult(run, run.spec, stepId, instance.key, {
                    status: 'failed',
                    failureKind: 'step-failed',
                    message: messageOf(error),
                }, now);
            }
        }
    }

    private async startJob(run: WorkflowRunState, step: WorkflowStep, instance: WorkflowStepInstanceState, now: Date): Promise<void> {
        const source = run.source;
        if (!source) throw new Error(`Step "${step.id}" needs a source event`);

        const role = source.role && isAgentRole(source.role) ? source.role : undefined;
        const input: CreateAgentJobInput = {
            repositoryFullName: source.repositoryFullName,
            sourcePlugin: source.sourcePlugin,
            sourceScope: source.sourceScope ?? source.repositoryFullName,
            codePlugin: source.codePlugin ?? source.sourcePlugin,
            issueNumber: source.issueNumber ?? 0,
            issueTitle: source.issueTitle ?? `${run.spec.name}: ${step.name ?? step.id}`,
            issueUrl: source.issueUrl ?? null,
            baseRef: source.baseRef ?? null,
            baseSha: source.baseSha ?? null,
            prompt: this.promptFor(run, step, instance),
            ownerId: source.ownerId ?? null,
            agentProvider: source.agentProvider ?? null,
            agentModel: source.agentModel ?? null,
            policySnapshot: source.policySnapshot ?? null,
            timeoutSeconds: step.budgets.timeoutSeconds || null,
            trigger: agentTriggerFor(run.trigger.kind),
            triggerActor: run.actor,
            ...(role ? { role } : {}),
            targetType: source.targetType ?? 'task',
            target: { type: 'task', workflowRunId: run.id, workflowStepId: step.id, workflowInstance: instance.key },
            parentJobId: source.parentJobId ?? null,
            originConversationId: source.conversationId ?? null,
            idempotencyKey: `workflow:${run.id}:${step.id}:${instance.key}:${instance.attempts}`,
        };

        const { job } = await this.jobs.createJob(input);
        instance.jobId = job.id;
        instance.subRunId = null;
        appendEvent(run, {
            type: 'job.started',
            message: `Step "${step.id}" started child job ${job.id}`,
            stepId: step.id,
            payload: { jobId: job.id, instance: instance.key },
        }, now);
    }

    private async startSubWorkflow(
        run: WorkflowRunState,
        step: WorkflowStep,
        instance: WorkflowStepInstanceState,
        ref: { scope: string | null; key: string; version: number | null },
        now: Date,
    ): Promise<void> {
        const childScope = ref.scope ?? run.workflow.scope;
        if (childScope === run.workflow.scope && ref.key === run.workflow.key) {
            throw new Error(`Step "${step.id}" points at its own workflow; a workflow cannot call itself`);
        }
        const childId = subRunId(run.id, step.id, instance.key, instance.attempts);
        let child = await this.tryGetRun(run.runScope, childId);
        if (!child) {
            child = await this.start({
                workflow: {
                    scope: childScope,
                    key: ref.key,
                    ...(ref.version ? { version: ref.version } : {}),
                },
                inputs: instance.value === null ? run.inputs : { ...run.inputs, item: instance.value },
                trigger: run.trigger,
                source: run.source,
                actor: run.actor,
                runScope: run.runScope,
                parent: { runId: run.id, scope: run.runScope, stepId: step.id, instanceKey: instance.key },
                runId: childId,
            });
        }
        instance.subRunId = child.id;
        instance.jobId = null;
        appendEvent(run, {
            type: 'subworkflow.started',
            message: `Step "${step.id}" started workflow run ${child.id}`,
            stepId: step.id,
            payload: { runId: child.id, instance: instance.key },
        }, now);
        await this.applyChildRun(run, step.id, instance.key, child, now);
    }

    private async applyChildRun(
        run: WorkflowRunState,
        stepId: string,
        instanceKey: string,
        child: WorkflowRunState,
        now: Date,
    ): Promise<void> {
        if (!isTerminalRunStatus(child.status)) return;
        if (child.status === 'succeeded') {
            Object.assign(run.artifacts, child.artifacts);
            applyInstanceResult(run, run.spec, stepId, instanceKey, {
                status: 'succeeded',
                outputs: { ...child.artifacts },
            }, now);
            return;
        }
        if (child.status === 'timed-out') {
            applyInstanceResult(run, run.spec, stepId, instanceKey, {
                status: 'failed',
                failureKind: 'timeout',
                message: `Sub-workflow ${child.id} timed out`,
            }, now);
            return;
        }
        if (child.status === 'cancelled') {
            applyInstanceResult(run, run.spec, stepId, instanceKey, {
                status: 'cancelled',
                message: `Sub-workflow ${child.id} was cancelled`,
            }, now);
            return;
        }
        applyInstanceResult(run, run.spec, stepId, instanceKey, {
            status: 'failed',
            failureKind: 'step-failed',
            message: child.failure?.message ?? `Sub-workflow ${child.id} failed`,
        }, now);
    }

    private async refreshChildren(run: WorkflowRunState, now: Date): Promise<void> {
        for (const { stepId, instance } of instancesOf(run)) {
            if (instance.status !== 'running' && instance.status !== 'retrying') continue;
            if (instance.subRunId) {
                try {
                    // Poll the child too, so one tick can finish a chain of nested workflows.
                    const child = await this.poll(run.runScope, instance.subRunId, now);
                    await this.applyChildRun(run, stepId, instance.key, child, now);
                } catch (error) {
                    this.logger.warn(`Could not poll sub-workflow ${instance.subRunId}: ${messageOf(error)}`);
                }
                continue;
            }
            if (!instance.jobId) continue;
            try {
                const job = await this.jobs.getJobOrThrow(instance.jobId);
                const outputs = job.state === 'SUCCEEDED' ? await this.jobOutputs(instance.jobId) : instance.outputs;
                this.applyChildEvent(run, {
                    jobId: instance.jobId,
                    state: job.state,
                    outputs,
                    message: job.failureMessage ?? null,
                }, now);
            } catch (error) {
                this.logger.warn(`Could not poll child job ${instance.jobId}: ${messageOf(error)}`);
            }
        }
    }

    private applyChildEvent(run: WorkflowRunState, event: ChildJobEvent, now: Date): boolean {
        const match = instancesOf(run).find(({ instance }) => instance.jobId === event.jobId);
        if (!match) return false;
        const { stepId, instance } = match;
        if (instance.status === 'succeeded' || instance.status === 'failed' || instance.status === 'cancelled') return true;

        if (event.outputs) instance.outputs = { ...instance.outputs, ...event.outputs };
        const state = event.state?.toUpperCase() ?? null;
        if (!state || !TERMINAL_JOB_STATES.has(state)) return true;

        if (state === 'SUCCEEDED') {
            applyInstanceResult(run, run.spec, stepId, instance.key, {
                status: 'succeeded',
                outputs: instance.outputs,
                failureKind: null,
                message: event.message ?? null,
            }, now);
        } else if (state === 'TIMED_OUT') {
            applyInstanceResult(run, run.spec, stepId, instance.key, {
                status: 'failed',
                failureKind: 'timeout',
                message: event.message ?? 'Child job timed out',
            }, now);
        } else if (state === 'CANCELLED') {
            applyInstanceResult(run, run.spec, stepId, instance.key, {
                status: 'cancelled',
                message: event.message ?? 'Child job cancelled',
            }, now);
        } else {
            applyInstanceResult(run, run.spec, stepId, instance.key, {
                status: 'failed',
                failureKind: event.failureKind ?? 'step-failed',
                message: event.message ?? 'Child job failed',
            }, now);
        }
        return true;
    }

    private async jobOutputs(jobId: string): Promise<Record<string, unknown>> {
        try {
            const events = await this.jobs.getEvents(jobId, 0, 200, true);
            return outputsFromEvents(events);
        } catch {
            return {};
        }
    }

    private async cancelNormalChildren(run: WorkflowRunState, reason: string, actor: string | null, now: Date): Promise<void> {
        const cancelable = ({ step, instance }: { step: WorkflowStep; instance: WorkflowStepInstanceState }) =>
            step.kind !== 'compensation' &&
            (instance.status === 'running' || instance.status === 'retrying' || instance.status === 'cancelled');
        const jobIds = instancesOf(run)
            .filter(cancelable)
            .map(({ instance }) => instance.jobId)
            .filter((id): id is string => Boolean(id));
        const childRunIds = instancesOf(run)
            .filter(cancelable)
            .map(({ instance }) => instance.subRunId)
            .filter((id): id is string => Boolean(id));
        await this.cancelJobs(jobIds, reason, actor);
        for (const childRunId of childRunIds) {
            try {
                await this.cancel(run.runScope, childRunId, reason, actor, now);
            } catch {
                // Best effort: the parent's failure is already recorded.
            }
        }
    }

    private async cancelJobs(jobIds: string[], reason: string, actor: string | null): Promise<void> {
        for (const jobId of jobIds) {
            try {
                await this.jobs.cancel(jobId, reason, actor);
            } catch (error) {
                this.logger.warn(`Could not cancel child job ${jobId}: ${messageOf(error)}`);
            }
        }
    }

    // --- prompts and storage ----------------------------------------------------

    private promptFor(run: WorkflowRunState, step: WorkflowStep, instance: WorkflowStepInstanceState): string {
        const lines = [
            step.prompt?.trim() ||
                (step.kind === 'check'
                    ? `Run the automatic check "${step.name ?? step.id}" and report whether it passed.`
                    : `Complete workflow step "${step.name ?? step.id}".`),
            '',
            `Workflow: ${run.spec.name} v${run.spec.version} (run ${run.id})`,
            `Step: ${step.id}${step.name ? ` — ${step.name}` : ''}`,
        ];
        if (instance.value !== null) lines.push(`Item (${instance.key}): ${JSON.stringify(instance.value)}`);
        lines.push('', `Inputs: ${JSON.stringify(run.inputs)}`);
        const upstream = step.dependsOn.map((id) => ({ step: id, outputs: run.steps[id]?.outputs ?? {} }));
        if (upstream.length > 0) lines.push(`Upstream outputs: ${JSON.stringify(upstream)}`);
        lines.push('', `Artifacts so far: ${JSON.stringify(run.artifacts)}`);
        if (step.outputs.length > 0) {
            lines.push(
                '',
                `Return a JSON object with these outputs: ${step.outputs
                    .map((output) => `${output.key} (${output.type}${output.required ? '' : ', optional'})`)
                    .join(', ')}.`,
            );
        }
        return lines.join('\n');
    }

    private stateFromDocument(document: DocumentView): WorkflowRunState {
        const raw = document.data as unknown as WorkflowRunState;
        if (!raw || typeof raw !== 'object' || !raw.spec) {
            throw new NotFoundException(`Workflow run ${document.scope}/${document.key} is not readable`);
        }
        const { spec } = parseWorkflowSpec(raw.spec);
        if (!spec) throw new NotFoundException(`Workflow run ${document.scope}/${document.key} has an invalid pinned spec`);
        return {
            ...raw,
            spec,
            runScope: raw.runScope ?? document.scope,
            revision: document.version,
            updatedAt: raw.updatedAt ?? document.updatedAt,
        };
    }

    private async save(run: WorkflowRunState): Promise<void> {
        const saved = await this.documents.put(WORKFLOW_RUN_KIND, run.runScope, run.id, run as unknown as Record<string, unknown>);
        run.revision = saved.version;
    }

    private async workflowExists(scope: string, key: string): Promise<boolean> {
        try {
            await this.documents.get(WORKFLOW_KIND, scope, key);
            return true;
        } catch (error) {
            if (error instanceof NotFoundException) return false;
            throw error;
        }
    }

    private async tryGetRun(runScope: string, runId: string): Promise<WorkflowRunState | null> {
        try {
            return await this.getRun(runScope, runId);
        } catch (error) {
            if (error instanceof NotFoundException) return null;
            throw error;
        }
    }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function scopeOf(scope: string | undefined): string {
    return scope?.trim() || 'global';
}

function assertSource(source: WorkflowSourceEvent): void {
    if (!source.sourcePlugin?.trim()) throw new BadRequestException('The source event needs a sourcePlugin');
    if (!source.repositoryFullName?.trim()) throw new BadRequestException('The source event needs a repositoryFullName');
}

function instancesOf(run: WorkflowRunState): Array<{ stepId: string; step: WorkflowStep; instance: WorkflowStepInstanceState }> {
    const result: Array<{ stepId: string; step: WorkflowStep; instance: WorkflowStepInstanceState }> = [];
    for (const step of run.spec.steps) {
        const state = run.steps[step.id];
        if (!state) continue;
        for (const instance of state.instances) result.push({ stepId: step.id, step, instance });
    }
    return result;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Workers report outputs in a few shapes; accept the common ones and ignore anything that is not an object. */
function outputsFromEvents(events: Array<{ type: string; payload: Record<string, unknown> | null }>): Record<string, unknown> {
    let outputs: Record<string, unknown> = {};
    for (const event of events) {
        const payload = event.payload;
        if (!payload) continue;
        const candidates = [payload.outputs, payload.artifacts];
        if (event.type.includes('result') && payload.result && typeof payload.result === 'object' && !Array.isArray(payload.result)) {
            candidates.push(payload.result as Record<string, unknown>);
        }
        for (const candidate of candidates) {
            if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
                outputs = { ...outputs, ...(candidate as Record<string, unknown>) };
            }
        }
    }
    return outputs;
}
