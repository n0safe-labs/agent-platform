import { createHash } from 'node:crypto';
import {
    checkGates,
    compensationPlan,
    evaluateCondition,
    planFanOut,
    resolveJoin,
    slaStatus,
    topologicalOrder,
    validateWorkflowInputs,
    workflowSpecSchema,
} from '@agent-platform/api-contracts';
import type {
    ConditionContext,
    GateBlocker,
    SlaStatus,
    WorkflowFailureKind,
    WorkflowSpec,
    WorkflowStep,
    WorkflowTrigger,
} from '@agent-platform/api-contracts';
import type { AgentJobTriggerName } from '@/modules/agent-jobs/services/agent-jobs.service';
import {
    RUN_EVENT_LIMIT,
    type ApprovalDecisionInput,
    type SubWorkflowRef,
    type WorkflowApprovalRecord,
    type WorkflowFailure,
    type WorkflowInstanceStatus,
    type WorkflowRunState,
    type WorkflowRunStatus,
    type WorkflowSourceEvent,
    type WorkflowStepInstanceState,
    type WorkflowStepState,
    type WorkflowStepStatus,
} from './workflow-runner.types';

const nowIso = (now: Date): string => now.toISOString();

/* ------------------------------------------------------------------ */
/* Creation and reading                                                */
/* ------------------------------------------------------------------ */

export function parseWorkflowSpec(value: unknown): { spec: WorkflowSpec | null; issues: string[] } {
    const parsed = workflowSpecSchema.safeParse(value);
    if (parsed.success) return { spec: parsed.data, issues: [] };
    return {
        spec: null,
        issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`),
    };
}

/** Defaults from the spec, then the caller's values; unknown keys are kept (they are only warnings). */
export function resolveInputs(spec: WorkflowSpec, values: Record<string, unknown>): Record<string, unknown> {
    const resolved: Record<string, unknown> = {};
    for (const input of spec.inputs) {
        const supplied = values[input.key];
        if (supplied !== undefined && supplied !== null) resolved[input.key] = supplied;
        else if (input.default !== null && input.default !== undefined) resolved[input.key] = input.default;
    }
    for (const [key, value] of Object.entries(values)) {
        if (!(key in resolved)) resolved[key] = value;
    }
    return resolved;
}

export function inputProblems(spec: WorkflowSpec, values: Record<string, unknown>): string[] {
    return validateWorkflowInputs(spec, values)
        .issues.filter((issue) => issue.severity === 'error')
        .map((issue) => issue.message);
}

export function createStepStates(spec: WorkflowSpec, now: Date): Record<string, WorkflowStepState> {
    const at = nowIso(now);
    const steps: Record<string, WorkflowStepState> = {};
    for (const step of spec.steps) {
        steps[step.id] = {
            id: step.id,
            kind: step.kind,
            status: 'pending',
            attempts: 0,
            instances: [],
            outputs: {},
            approvals: [],
            startedAt: null,
            finishedAt: null,
            updatedAt: at,
            retryAt: null,
            failure: null,
            skippedReason: null,
        };
    }
    return steps;
}

export function createRunState(args: {
    id: string;
    runScope: string;
    workflow: WorkflowRunState['workflow'];
    spec: WorkflowSpec;
    trigger: WorkflowTrigger;
    source: WorkflowSourceEvent | null;
    inputs: Record<string, unknown>;
    actor: string | null;
    parent: WorkflowRunState['parent'];
    now: Date;
}): WorkflowRunState {
    const at = nowIso(args.now);
    return {
        id: args.id,
        runScope: args.runScope,
        workflow: args.workflow,
        spec: args.spec,
        status: 'running',
        trigger: args.trigger,
        source: args.source,
        inputs: args.inputs,
        actor: args.actor,
        steps: createStepStates(args.spec, args.now),
        checks: {},
        artifacts: {},
        attempts: 0,
        failure: null,
        failureChildrenCancelledAt: null,
        compensation: null,
        gateBlockers: [],
        sla: null,
        parent: args.parent,
        events: [],
        revision: 0,
        createdAt: at,
        updatedAt: at,
        startedAt: at,
        finishedAt: null,
        pausedAt: null,
        pauseReason: null,
    };
}

export function isTerminalStepStatus(status: WorkflowStepStatus | WorkflowInstanceStatus): boolean {
    return status === 'succeeded' || status === 'failed' || status === 'skipped' || status === 'cancelled';
}

export function isTerminalRunStatus(status: WorkflowRunStatus): boolean {
    return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'timed-out';
}

export function appendEvent(
    run: WorkflowRunState,
    event: { type: string; message: string; stepId?: string | null; payload?: Record<string, unknown> },
    now: Date,
): void {
    const seq = (run.events.at(-1)?.seq ?? 0) + 1;
    run.events.push({
        seq,
        type: event.type,
        message: event.message,
        stepId: event.stepId ?? null,
        at: nowIso(now),
        ...(event.payload ? { payload: event.payload } : {}),
    });
    if (run.events.length > RUN_EVENT_LIMIT) run.events.splice(0, run.events.length - RUN_EVENT_LIMIT);
    run.updatedAt = nowIso(now);
}

export function conditionContext(run: Pick<WorkflowRunState, 'inputs' | 'steps'>): ConditionContext {
    return {
        inputs: run.inputs,
        steps: Object.fromEntries(Object.entries(run.steps).map(([id, step]) => [id, { outputs: step.outputs }])),
    };
}

/** Agent jobs do not know about workflows; this is the closest valid trigger for each workflow trigger. */
export function agentTriggerFor(kind: WorkflowTrigger['kind']): AgentJobTriggerName {
    if (kind === 'pr') return 'pull_request';
    if (kind === 'issue') return 'issue_opened';
    return 'manual';
}

/** `metadata.subWorkflows[stepId]` is either a key in the same scope or `{ scope, key, version }`. */
export function subWorkflowRef(spec: WorkflowSpec, stepId: string): SubWorkflowRef | null {
    const raw = spec.metadata?.subWorkflows;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const entry = (raw as Record<string, unknown>)[stepId];
    if (typeof entry === 'string' && entry.trim()) return { scope: null, key: entry.trim(), version: null };
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    if (typeof record.key !== 'string' || !record.key.trim()) return null;
    return {
        scope: typeof record.scope === 'string' && record.scope.trim() ? record.scope.trim() : null,
        key: record.key.trim(),
        version: typeof record.version === 'number' && Number.isInteger(record.version) && record.version >= 1 ? record.version : null,
    };
}

/** Deterministic child run id: a retried parent step reuses the same child instead of starting a second one. */
export function subRunId(parentRunId: string, stepId: string, instanceKey: string, attempt: number): string {
    return `wf-${createHash('sha256').update(`${parentRunId}\0${stepId}\0${instanceKey}\0${attempt}`).digest('hex').slice(0, 32)}`;
}

/* ------------------------------------------------------------------ */
/* Retries                                                             */
/* ------------------------------------------------------------------ */

export function retryDelayMs(step: WorkflowStep, attempt: number): number {
    const base = step.retry.delaySeconds * 1_000;
    if (step.retry.backoff === 'exponential') return base * 2 ** Math.max(0, attempt - 1);
    if (step.retry.backoff === 'linear') return base * Math.max(1, attempt);
    return base;
}

function retryCategory(kind: WorkflowFailureKind | 'rate_limit'): 'failure' | 'timeout' | 'rate_limit' {
    if (kind === 'timeout') return 'timeout';
    if (kind === 'rate_limit') return 'rate_limit';
    return 'failure';
}

/**
 * An empty `retryOn` list means "retry ordinary failures and timeouts"; a non-empty list is an explicit filter.
 * Approval rejections never retry: a person said no.
 */
export function retryAllowed(step: WorkflowStep, kind: WorkflowFailureKind | 'rate_limit'): boolean {
    if (kind === 'approval-rejected' || kind === 'publish-rejected') return false;
    const category = retryCategory(kind);
    if (step.retry.retryOn.length === 0) return category !== 'rate_limit';
    return step.retry.retryOn.includes(category);
}

/* ------------------------------------------------------------------ */
/* Outputs and artifacts                                               */
/* ------------------------------------------------------------------ */

function aggregateOutputs(step: WorkflowStep, instances: WorkflowStepInstanceState[]): Record<string, unknown> {
    const outputs: Record<string, unknown> = {};
    for (const output of step.outputs) {
        const values = instances
            .filter((instance) => instance.status === 'succeeded')
            .map((instance) => instance.outputs[output.key])
            .filter((value) => value !== undefined);
        if (values.length === 0) continue;
        outputs[output.key] = step.fanOut ? values : values[0];
    }
    return outputs;
}

export function produceArtifacts(run: WorkflowRunState, spec: WorkflowSpec, stepId: string): void {
    const produced = run.steps[stepId]?.outputs ?? {};
    for (const artifact of spec.artifacts) {
        if (artifact.from.step !== stepId) continue;
        if (Object.prototype.hasOwnProperty.call(produced, artifact.from.output)) {
            run.artifacts[artifact.key] = produced[artifact.from.output];
        }
    }
}

function recomputeStepState(run: WorkflowRunState, spec: WorkflowSpec, stepId: string, now: Date): void {
    const state = run.steps[stepId]!;
    const step = spec.steps.find((candidate) => candidate.id === stepId);
    if (!step || state.instances.length === 0) return;

    const statuses = state.instances.map((instance) => instance.status);
    state.attempts = Math.max(0, ...state.instances.map((instance) => instance.attempts));
    state.updatedAt = nowIso(now);

    if (statuses.includes('running') || statuses.includes('pending')) {
        state.status = 'running';
        state.retryAt = null;
        return;
    }
    if (statuses.includes('retrying')) {
        state.status = 'retrying';
        state.retryAt =
            state.instances
                .filter((instance) => instance.status === 'retrying')
                .map((instance) => instance.nextAttemptAt)
                .filter((value): value is string => Boolean(value))
                .sort()[0] ?? null;
        return;
    }
    const failed = state.instances.find((instance) => instance.status === 'failed');
    if (failed) {
        state.status = 'failed';
        state.failure = failed.failure;
        state.finishedAt = nowIso(now);
        return;
    }
    if (statuses.includes('cancelled')) {
        state.status = 'cancelled';
        state.finishedAt = nowIso(now);
        return;
    }
    state.status = 'succeeded';
    state.outputs = aggregateOutputs(step, state.instances);
    state.finishedAt = nowIso(now);
    state.retryAt = null;
    produceArtifacts(run, spec, stepId);
}

export interface InstanceResult {
    status: 'succeeded' | 'failed' | 'cancelled';
    outputs?: Record<string, unknown> | null;
    failureKind?: WorkflowFailureKind | 'rate_limit' | null;
    message?: string | null;
}

/**
 * Applies one child outcome. A failed instance may become `retrying`; the next `advance` is what starts a new attempt.
 * Idempotent: a late event for an already-terminal instance is ignored.
 */
export function applyInstanceResult(
    run: WorkflowRunState,
    spec: WorkflowSpec,
    stepId: string,
    instanceKey: string,
    result: InstanceResult,
    now: Date,
): void {
    const state = run.steps[stepId];
    const step = spec.steps.find((candidate) => candidate.id === stepId);
    const instance = state?.instances.find((candidate) => candidate.key === instanceKey);
    if (!state || !step || !instance || isTerminalStepStatus(instance.status)) return;

    instance.finishedAt = nowIso(now);
    instance.nextAttemptAt = null;

    if (result.status === 'succeeded') {
        instance.status = 'succeeded';
        instance.failure = null;
        instance.outputs = { ...instance.outputs, ...(result.outputs ?? {}) };
        if (step.kind === 'check') run.checks[stepId] = true;
        appendEvent(run, { type: 'step.instance_succeeded', message: `Step "${stepId}" instance ${instanceKey} succeeded`, stepId }, now);
    } else if (result.status === 'cancelled') {
        instance.status = 'cancelled';
        instance.failure = { kind: 'step-failed', message: result.message ?? 'Child job was cancelled', stepId, at: nowIso(now) };
        appendEvent(run, { type: 'step.instance_cancelled', message: `Step "${stepId}" instance ${instanceKey} was cancelled`, stepId }, now);
    } else {
        const kind: WorkflowFailureKind | 'rate_limit' = result.failureKind ?? (step.kind === 'check' ? 'check-failed' : 'step-failed');
        const failure: WorkflowFailure = {
            kind,
            message: result.message ?? `Step "${stepId}" failed`,
            stepId,
            at: nowIso(now),
        };
        instance.failure = failure;
        if (step.retry.maxAttempts > instance.attempts && retryAllowed(step, kind)) {
            const delay = retryDelayMs(step, instance.attempts);
            instance.status = 'retrying';
            instance.nextAttemptAt = new Date(now.getTime() + delay).toISOString();
            appendEvent(run, {
                type: 'step.retrying',
                message: `Step "${stepId}" instance ${instanceKey} failed (${kind}); retrying in ${Math.round(delay / 1_000)}s`,
                stepId,
                payload: { failureKind: kind, attempt: instance.attempts, delayMs: delay },
            }, now);
        } else {
            instance.status = 'failed';
            if (step.kind === 'check') run.checks[stepId] = false;
            appendEvent(run, {
                type: 'step.instance_failed',
                message: `Step "${stepId}" instance ${instanceKey} failed: ${failure.message}`,
                stepId,
                payload: { failureKind: kind },
            }, now);
        }
    }

    recomputeStepState(run, spec, stepId, now);
}

/* ------------------------------------------------------------------ */
/* Planning                                                            */
/* ------------------------------------------------------------------ */

export type PlannedInstance = { key: string; index: number; value: unknown };

export type WorkflowAction =
    | { kind: 'skip'; stepId: string; reason: string }
    | { kind: 'fail'; stepId: string; failureKind: WorkflowFailureKind; message: string }
    | { kind: 'join'; stepId: string; status: 'succeeded' | 'failed'; message: string }
    | { kind: 'approval'; stepId: string }
    | { kind: 'start'; stepId: string; instances: PlannedInstance[] }
    | { kind: 'retry'; stepId: string; instances: PlannedInstance[] }
    | { kind: 'none' };

function stepOrder(spec: WorkflowSpec): string[] {
    return topologicalOrder(spec);
}

function dueInstances(state: WorkflowStepState, now: Date): PlannedInstance[] {
    return state.instances
        .filter((instance) => instance.status === 'retrying')
        .filter((instance) => !instance.nextAttemptAt || Date.parse(instance.nextAttemptAt) <= now.getTime())
        .map((instance) => ({ key: instance.key, index: instance.index, value: instance.value }));
}

export interface JoinProgress {
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;
    quorum: number;
    satisfied: boolean;
    possible: boolean;
}

/** A fan-out dependency contributes one unit per instance; every other dependency contributes one. */
export function joinProgress(step: WorkflowStep, dependencies: WorkflowStepState[]): JoinProgress {
    const units: Array<WorkflowStepStatus | WorkflowInstanceStatus> = [];
    for (const dependency of dependencies) {
        if (dependency.instances.length > 0) for (const instance of dependency.instances) units.push(instance.status);
        else units.push(dependency.status);
    }
    const total = units.length;
    const succeeded = units.filter((status) => status === 'succeeded').length;
    const skipped = units.filter((status) => status === 'skipped').length;
    const failed = units.filter((status) => status === 'failed' || status === 'cancelled').length;
    const join = step.join ?? { policy: 'all' as const, quorum: 1, onSkipped: 'wait' as const };
    const completed = succeeded + (join.onSkipped === 'continue' ? skipped : 0);
    const result = resolveJoin(join, completed, total, failed);
    const undecided = total - succeeded - skipped - failed;
    return {
        total,
        succeeded,
        failed,
        skipped,
        quorum: result.quorum,
        satisfied: result.satisfied,
        possible: total > 0 && completed + undecided >= result.quorum,
    };
}

function evaluateSelected(step: WorkflowStep, run: WorkflowRunState): { ok: true; selected: boolean } | { ok: false; message: string } {
    if (!step.when) return { ok: true, selected: true };
    try {
        return { ok: true, selected: evaluateCondition(step.when, conditionContext(run)) };
    } catch (error) {
        return { ok: false, message: `Condition of step "${step.id}" could not be evaluated: ${(error as Error).message}` };
    }
}

function planNormal(spec: WorkflowSpec, run: WorkflowRunState, now: Date): WorkflowAction {
    const byId = new Map(spec.steps.map((step) => [step.id, step]));
    for (const id of stepOrder(spec)) {
        const step = byId.get(id)!;
        if (step.kind === 'compensation') continue;
        const state = run.steps[id]!;

        if (state.status === 'running' || state.status === 'retrying') {
            // One fan-out instance may be retrying while another is still running; retry only the due one.
            const due = dueInstances(state, now);
            if (due.length > 0) return { kind: 'retry', stepId: id, instances: due };
            continue;
        }
        if (state.status !== 'pending') continue;

        const dependencies = step.dependsOn.map((dependency) => run.steps[dependency]!);

        if (step.kind === 'join') {
            const progress = joinProgress(step, dependencies);
            if (progress.satisfied) {
                const selected = evaluateSelected(step, run);
                if (!selected.ok) return { kind: 'fail', stepId: id, failureKind: 'step-failed', message: selected.message };
                if (!selected.selected) return { kind: 'skip', stepId: id, reason: `Condition is false: ${step.when}` };
                return {
                    kind: 'join',
                    stepId: id,
                    status: 'succeeded',
                    message: `Join satisfied (${progress.succeeded}/${progress.total}, quorum ${progress.quorum})`,
                };
            }
            if (!progress.possible) {
                return {
                    kind: 'join',
                    stepId: id,
                    status: 'failed',
                    message: `Join cannot be satisfied (${progress.succeeded} succeeded, ${progress.failed} failed, ${progress.skipped} skipped of ${progress.total})`,
                };
            }
            continue;
        }

        const failedDependency = dependencies.find((dependency) => dependency.status === 'failed');
        const skippedDependency = dependencies.find((dependency) => dependency.status === 'skipped' || dependency.status === 'cancelled');
        if (failedDependency && !spec.onFailure.continueOnFailure) {
            return { kind: 'skip', stepId: id, reason: `Dependency "${failedDependency.id}" failed` };
        }
        if (skippedDependency) {
            return { kind: 'skip', stepId: id, reason: `Dependency "${skippedDependency.id}" did not run` };
        }
        if (dependencies.some((dependency) => !isTerminalStepStatus(dependency.status))) continue;

        const selected = evaluateSelected(step, run);
        if (!selected.ok) return { kind: 'fail', stepId: id, failureKind: 'step-failed', message: selected.message };
        if (!selected.selected) return { kind: 'skip', stepId: id, reason: `Condition is false: ${step.when}` };

        if (step.kind === 'approval') return { kind: 'approval', stepId: id };

        try {
            const planned = step.fanOut
                ? planFanOut(step, conditionContext(run)).map((instance) => ({
                      key: instance.key,
                      index: instance.index,
                      value: instance.value,
                  }))
                : [{ key: step.id, index: 0, value: null }];
            if (planned.length === 0) {
                return { kind: 'join', stepId: id, status: 'succeeded', message: 'Fan-out source is empty' };
            }
            return { kind: 'start', stepId: id, instances: planned };
        } catch (error) {
            return {
                kind: 'fail',
                stepId: id,
                failureKind: 'step-failed',
                message: `Step "${id}" could not be expanded: ${(error as Error).message}`,
            };
        }
    }
    return { kind: 'none' };
}

function planCompensation(spec: WorkflowSpec, run: WorkflowRunState, now: Date): WorkflowAction {
    if (!run.compensation) return { kind: 'none' };
    const byId = new Map(spec.steps.map((step) => [step.id, step]));
    for (const id of run.compensation.steps) {
        const step = byId.get(id);
        const state = run.steps[id];
        if (!step || !state) continue;
        if (state.status === 'running' || state.status === 'retrying') {
            // One fan-out instance may be retrying while another is still running; retry only the due one.
            const due = dueInstances(state, now);
            if (due.length > 0) return { kind: 'retry', stepId: id, instances: due };
            continue;
        }
        if (state.status !== 'pending') continue;
        const selected = evaluateSelected(step, run);
        if (!selected.ok) return { kind: 'fail', stepId: id, failureKind: 'step-failed', message: selected.message };
        if (!selected.selected) return { kind: 'skip', stepId: id, reason: `Condition is false: ${step.when}` };
        try {
            const planned = step.fanOut
                ? planFanOut(step, conditionContext(run)).map((instance) => ({
                      key: instance.key,
                      index: instance.index,
                      value: instance.value,
                  }))
                : [{ key: step.id, index: 0, value: null }];
            return { kind: 'start', stepId: id, instances: planned };
        } catch (error) {
            return {
                kind: 'fail',
                stepId: id,
                failureKind: 'step-failed',
                message: `Compensation step "${id}" could not be expanded: ${(error as Error).message}`,
            };
        }
    }
    return { kind: 'none' };
}

/** The next deterministic transition. Starting a job is left to the service, which attaches the child id. */
export function planNextAction(spec: WorkflowSpec, run: WorkflowRunState, now: Date): WorkflowAction {
    if (isTerminalRunStatus(run.status) || run.status === 'paused') return { kind: 'none' };
    if (run.compensation) return planCompensation(spec, run, now);
    return planNormal(spec, run, now);
}

function createInstance(planned: PlannedInstance, now: Date): WorkflowStepInstanceState {
    return {
        key: planned.key,
        index: planned.index,
        value: planned.value,
        status: 'running',
        attempts: 0,
        jobId: null,
        subRunId: null,
        outputs: {},
        startedAt: nowIso(now),
        finishedAt: null,
        nextAttemptAt: null,
        failure: null,
    };
}

/** Applies a plan action to the in-memory state; child job creation happens afterwards in the service. */
export function applyAction(run: WorkflowRunState, spec: WorkflowSpec, action: WorkflowAction, now: Date): void {
    if (action.kind === 'none') return;
    const step = spec.steps.find((candidate) => candidate.id === action.stepId)!;
    const state = run.steps[action.stepId]!;

    if (action.kind === 'skip') {
        state.status = 'skipped';
        state.skippedReason = action.reason;
        state.finishedAt = nowIso(now);
        appendEvent(run, { type: 'step.skipped', message: `Step "${action.stepId}" skipped: ${action.reason}`, stepId: action.stepId }, now);
        return;
    }
    if (action.kind === 'fail') {
        state.status = 'failed';
        state.failure = { kind: action.failureKind, message: action.message, stepId: action.stepId, at: nowIso(now) };
        state.finishedAt = nowIso(now);
        appendEvent(run, { type: 'step.failed', message: `Step "${action.stepId}" failed: ${action.message}`, stepId: action.stepId }, now);
        return;
    }
    if (action.kind === 'join') {
        state.status = action.status;
        state.finishedAt = nowIso(now);
        if (action.status === 'succeeded') {
            // A real join has no outputs; an empty fan-out is a non-join step completed with empty arrays.
            state.outputs =
                step.kind === 'join' ? {} : Object.fromEntries(step.outputs.map((output) => [output.key, []]));
            produceArtifacts(run, spec, action.stepId);
            appendEvent(run, { type: 'step.succeeded', message: `Step "${action.stepId}" succeeded: ${action.message}`, stepId: action.stepId }, now);
        } else {
            state.failure = { kind: 'step-failed', message: action.message, stepId: action.stepId, at: nowIso(now) };
            appendEvent(run, { type: 'step.failed', message: `Step "${action.stepId}" failed: ${action.message}`, stepId: action.stepId }, now);
        }
        return;
    }
    if (action.kind === 'approval') {
        state.status = 'awaiting-approval';
        state.startedAt ??= nowIso(now);
        appendEvent(run, {
            type: 'approval.requested',
            message: `Step "${action.stepId}" needs approval (${step.approvals.map((entry) => `${entry.role} x${entry.quorum}`).join(', ')})`,
            stepId: action.stepId,
        }, now);
        return;
    }

    for (const planned of action.instances) {
        let instance = state.instances.find((candidate) => candidate.key === planned.key);
        if (action.kind === 'start') {
            if (!instance) {
                instance = createInstance(planned, now);
                state.instances.push(instance);
            }
            instance.status = 'running';
            instance.nextAttemptAt = null;
            if (instance.attempts === 0) {
                instance.attempts = 1;
                run.attempts += 1;
            }
            instance.startedAt ??= nowIso(now);
            instance.finishedAt = null;
        } else {
            if (!instance) {
                instance = createInstance(planned, now);
                state.instances.push(instance);
            }
            instance.attempts += 1;
            run.attempts += 1;
            instance.status = 'running';
            instance.startedAt = nowIso(now);
            instance.finishedAt = null;
            instance.nextAttemptAt = null;
            instance.failure = null;
        }
    }
    state.status = 'running';
    state.retryAt = null;
    state.failure = null;
    state.attempts = Math.max(0, ...state.instances.map((instance) => instance.attempts));
    state.startedAt ??= nowIso(now);
    appendEvent(run, {
        type: action.kind === 'start' ? 'step.started' : 'step.retried',
        message:
            action.kind === 'start'
                ? `Step "${action.stepId}" started${action.instances.length > 1 ? ` (${action.instances.length} instances)` : ''}`
                : `Step "${action.stepId}" retrying ${action.instances.length} instance(s)`,
        stepId: action.stepId,
        payload: { instances: action.instances.map((instance) => instance.key) },
    }, now);
}

/* ------------------------------------------------------------------ */
/* Gates, approvals and SLA                                            */
/* ------------------------------------------------------------------ */

export function gateBlockersFor(run: WorkflowRunState, spec: WorkflowSpec, now: Date): GateBlocker[] {
    const approved = spec.steps
        .filter((step) => step.kind === 'approval' && run.steps[step.id]?.status === 'succeeded')
        .map((step) => step.id);
    const artifacts = Object.fromEntries(
        spec.steps.map((step) => [step.id, run.steps[step.id]?.outputs ?? {}]),
    );
    const blockers = checkGates(spec, {
        approved,
        checks: run.checks,
        artifacts,
        startedAt: run.startedAt,
        now,
    }).blockers;
    // A fan-out step's declared outputs describe ONE instance; this runner aggregates them into an array. The
    // contract's artifact validator has no fan-out concept, so an array against a `string` output would otherwise
    // block every successful fan-out run. Keep every other artifact/type error.
    const fanOutSteps = new Set(spec.steps.filter((step) => step.fanOut).map((step) => step.id));
    const approvalSteps = spec.steps.filter((step) => step.kind === 'approval');
    const allApprovalsSkipped =
        approvalSteps.length > 0 && approvalSteps.every((step) => run.steps[step.id]?.status === 'skipped');
    return blockers.filter((blocker) => {
        if (blocker.stepId) {
            const stepStatus = run.steps[blocker.stepId]?.status;
            // A condition can legitimately skip a branch; its declared outputs are not missing work.
            if ((blocker.code === 'missing-output' || blocker.code === 'invalid-output-type') && stepStatus !== 'succeeded') {
                return false;
            }
            if (blocker.code === 'approval-required' && stepStatus === 'skipped') return false;
            // A fan-out step's declared outputs describe ONE instance and are aggregated into an array here.
            if (fanOutSteps.has(blocker.stepId) && (blocker.code === 'invalid-output-type' || blocker.code === 'artifact-type-mismatch')) {
                return false;
            }
        }
        // If every approval branch was skipped by its condition, the publish gate has nothing to approve.
        if (blocker.code === 'publish-approval' && allApprovalsSkipped) return false;
        return true;
    });
}

export type ApprovalOutcome = { ok: true; changed: boolean; satisfied: boolean } | { ok: false; reason: string };

/** Records one human decision and recomputes whether every role's quorum is met. */
export function decideApproval(
    run: WorkflowRunState,
    spec: WorkflowSpec,
    stepId: string,
    input: ApprovalDecisionInput,
    now: Date,
): ApprovalOutcome {
    const step = spec.steps.find((candidate) => candidate.id === stepId);
    const state = run.steps[stepId];
    if (!step || !state) return { ok: false, reason: `Unknown step "${stepId}"` };
    if (step.kind !== 'approval') return { ok: false, reason: `Step "${stepId}" is not an approval step` };
    if (state.status !== 'awaiting-approval') return { ok: false, reason: `Step "${stepId}" is not waiting for approval` };
    if (!input.actor.trim()) return { ok: false, reason: 'An approval needs an actor' };

    const requirements = step.approvals;
    if (requirements.length === 0) return { ok: false, reason: `Step "${stepId}" has no approvers` };
    const role = input.role?.trim() || (requirements.length === 1 ? requirements[0]!.role : null);
    if (!role) return { ok: false, reason: `Step "${stepId}" has several approver roles; name one` };
    if (!requirements.some((requirement) => requirement.role === role)) {
        return { ok: false, reason: `Role "${role}" cannot approve step "${stepId}"` };
    }

    const existing = state.approvals.find(
        (approval) => approval.actor === input.actor && approval.role === role,
    );
    if (existing) return { ok: true, changed: false, satisfied: false };

    const record: WorkflowApprovalRecord = {
        actor: input.actor,
        role,
        decision: input.decision,
        comment: input.comment?.trim() || null,
        at: nowIso(now),
    };
    state.approvals.push(record);
    appendEvent(run, {
        type: input.decision === 'approve' ? 'approval.granted' : 'approval.rejected',
        message:
            input.decision === 'approve'
                ? `${input.actor} approved step "${stepId}"${input.comment ? `: ${input.comment.trim()}` : ''}`
                : `${input.actor} rejected step "${stepId}"${input.comment ? `: ${input.comment.trim()}` : ''}`,
        stepId,
        payload: { actor: input.actor, role, decision: input.decision },
    }, now);

    if (input.decision === 'reject') {
        state.status = 'failed';
        state.failure = { kind: 'approval-rejected', message: input.comment?.trim() || `${input.actor} rejected the approval`, stepId, at: nowIso(now) };
        state.finishedAt = nowIso(now);
        return { ok: true, changed: true, satisfied: false };
    }

    const satisfied = requirements.every((requirement) => {
        const actors = new Set(
            state.approvals
                .filter((approval) => approval.decision === 'approve' && approval.role === requirement.role)
                .map((approval) => approval.actor),
        );
        return actors.size >= requirement.quorum;
    });
    if (satisfied) {
        state.status = 'succeeded';
        state.finishedAt = nowIso(now);
        produceArtifacts(run, spec, stepId);
        appendEvent(run, { type: 'step.succeeded', message: `Step "${stepId}" approved`, stepId }, now);
    }
    return { ok: true, changed: true, satisfied };
}

export type RecordCheckOutcome = { ok: true; changed: boolean } | { ok: false; reason: string };

/** An automatic check reported from outside: no job is needed (a running one is cancelled by the service). */
export function recordCheckResult(
    run: WorkflowRunState,
    spec: WorkflowSpec,
    stepId: string,
    passed: boolean,
    detail: Record<string, unknown> | null,
    now: Date,
): RecordCheckOutcome {
    const step = spec.steps.find((candidate) => candidate.id === stepId);
    const state = run.steps[stepId];
    if (!step || !state) return { ok: false, reason: `Unknown step "${stepId}"` };
    if (step.kind !== 'check') return { ok: false, reason: `Step "${stepId}" is not an automatic check` };
    if (state.status === 'succeeded' || state.status === 'failed') return { ok: true, changed: false };

    state.instances = state.instances.map((instance) => ({
        ...instance,
        status: 'cancelled',
        finishedAt: nowIso(now),
        nextAttemptAt: null,
        jobId: null,
    }));
    state.status = passed ? 'succeeded' : 'failed';
    state.outputs = detail ?? {};
    state.finishedAt = nowIso(now);
    state.startedAt ??= nowIso(now);
    run.checks[stepId] = passed;
    if (!passed) {
        state.failure = { kind: 'check-failed', message: `Automatic check "${stepId}" failed`, stepId, at: nowIso(now) };
    }
    if (passed) produceArtifacts(run, spec, stepId);
    appendEvent(run, {
        type: passed ? 'check.passed' : 'check.failed',
        message: `Automatic check "${stepId}" ${passed ? 'passed' : 'failed'}`,
        stepId,
    }, now);
    return { ok: true, changed: true };
}

function setRunStatus(
    run: WorkflowRunState,
    status: WorkflowRunStatus,
    now: Date,
    event?: { type: string; message: string; payload?: Record<string, unknown> },
): void {
    const changed = run.status !== status;
    run.status = status;
    run.updatedAt = nowIso(now);
    if (changed && event) appendEvent(run, event, now);
}

function finishRunFailure(run: WorkflowRunState, now: Date): void {
    const status: WorkflowRunStatus = run.failure?.kind === 'timeout' ? 'timed-out' : 'failed';
    setRunStatus(run, status, now, {
        type: status === 'timed-out' ? 'run.timed-out' : 'run.failed',
        message: run.failure?.message ?? 'The workflow failed',
        payload: { failureKind: run.failure?.kind ?? 'step-failed' },
    });
    run.finishedAt = nowIso(now);
}

/** Starts compensation when the failure matches a rule, then finishes; otherwise finishes immediately. */
export function beginRunFailure(run: WorkflowRunState, spec: WorkflowSpec, failure: WorkflowFailure, now: Date): void {
    if (run.failure) return;
    run.failure = failure;

    // No normal step may start after the run has failed.
    for (const step of spec.steps) {
        if (step.kind === 'compensation') continue;
        const state = run.steps[step.id]!;
        if (state.status === 'running' || state.status === 'retrying' || state.status === 'awaiting-approval') {
            state.status = 'cancelled';
            state.finishedAt = nowIso(now);
            state.instances = state.instances.map((instance) => ({
                ...instance,
                status: instance.status === 'succeeded' ? instance.status : 'cancelled',
                finishedAt: instance.finishedAt ?? nowIso(now),
                nextAttemptAt: null,
            }));
        } else if (state.status === 'pending') {
            state.status = 'skipped';
            state.skippedReason = 'The run failed';
            state.finishedAt = nowIso(now);
        }
    }

    if (failure.kind !== 'cancelled') {
        const plan = compensationPlan(spec, failure.kind as WorkflowFailureKind);
        if (plan.matched) {
            run.compensation = { status: 'running', steps: plan.steps, startedAt: nowIso(now), finishedAt: null };
            for (const id of plan.steps) {
                const state = run.steps[id]!;
                state.status = 'pending';
                state.instances = [];
                state.outputs = {};
                state.approvals = [];
                state.attempts = 0;
                state.startedAt = null;
                state.finishedAt = null;
                state.retryAt = null;
                state.failure = null;
                state.skippedReason = null;
            }
            setRunStatus(run, 'compensating', now, {
                type: 'run.compensating',
                message: `Compensating after ${failure.kind}: ${plan.steps.join(', ')}`,
                payload: { failureKind: failure.kind, steps: plan.steps },
            });
            return;
        }
    }

    finishRunFailure(run, now);
}

/** Recomputes the run's status from its steps; idempotent, so `advance` may call it after every action. */
export function settleRun(run: WorkflowRunState, spec: WorkflowSpec, now: Date): void {
    if (run.status === 'paused' || run.status === 'cancelled' || isTerminalRunStatus(run.status)) return;

    if (run.compensation) {
        const states = run.compensation.steps.map((id) => run.steps[id]!);
        if (states.some((state) => !isTerminalStepStatus(state.status))) {
            setRunStatus(run, 'compensating', now);
            return;
        }
        const failed = states.some((state) => state.status === 'failed' || state.status === 'cancelled');
        run.compensation = {
            ...run.compensation,
            status: failed ? 'failed' : 'succeeded',
            finishedAt: nowIso(now),
        };
        finishRunFailure(run, now);
        appendEvent(run, {
            type: 'run.compensated',
            message: `Compensation ${failed ? 'failed' : 'succeeded'}`,
            payload: { status: run.compensation.status },
        }, now);
        return;
    }

    const normalSteps = spec.steps.filter((step) => step.kind !== 'compensation');
    const states = normalSteps.map((step) => run.steps[step.id]!);
    const failed = states.find((state) => state.status === 'failed' || state.status === 'cancelled');
    const active = states.some((state) => !isTerminalStepStatus(state.status));

    if (failed && !active) {
        beginRunFailure(
            run,
            spec,
            failed.failure ?? { kind: 'step-failed', message: `Step "${failed.id}" failed`, stepId: failed.id, at: nowIso(now) },
            now,
        );
        return;
    }
    if (active) {
        const awaiting = states.some((state) => state.status === 'awaiting-approval');
        const working = states.some((state) => state.status === 'running' || state.status === 'retrying' || state.status === 'pending');
        setRunStatus(run, awaiting && !working ? 'waiting-approval' : 'running', now);
        return;
    }

    const blockers = gateBlockersFor(run, spec, now);
    run.gateBlockers = blockers;
    if (blockers.some((blocker) => blocker.kind === 'sla')) {
        beginRunFailure(
            run,
            spec,
            { kind: 'timeout', message: 'The workflow passed its SLA deadline', stepId: null, at: nowIso(now) },
            now,
        );
        return;
    }
    if (blockers.length > 0) {
        const wasWaiting = run.status === 'waiting-gate';
        setRunStatus(run, 'waiting-gate', now, {
            type: 'run.gate_blocked',
            message: `The workflow is waiting on ${blockers.length} gate blocker(s): ${blockers.map((blocker) => blocker.code).join(', ')}`,
            payload: { blockers },
        });
        if (wasWaiting) run.gateBlockers = blockers;
        return;
    }

    setRunStatus(run, 'succeeded', now, { type: 'run.succeeded', message: 'The workflow succeeded' });
    run.finishedAt = nowIso(now);
}

/** Stores the SLA state and fails the run when the deadline passes. Returns the latest snapshot. */
export function applySla(run: WorkflowRunState, spec: WorkflowSpec, now: Date): SlaStatus | null {
    if (!spec.sla) {
        run.sla = null;
        return null;
    }
    const status = slaStatus(spec, run.startedAt, now);
    const previous = run.sla?.state;
    run.sla = status;
    if (status && status.state !== 'ok' && status.state !== previous) {
        appendEvent(run, {
            type: `sla.${status.state}`,
            message: `Workflow SLA is ${status.state} (${status.remainingSeconds}s remaining)`,
            payload: { deadline: status.deadline, usedPercent: status.usedPercent },
        }, now);
    }
    if (status?.overdue && !run.failure && !isTerminalRunStatus(run.status)) {
        beginRunFailure(
            run,
            spec,
            { kind: 'timeout', message: `The workflow passed its SLA deadline (${status.deadline})`, stepId: null, at: nowIso(now) },
            now,
        );
    }
    return status;
}

/* ------------------------------------------------------------------ */
/* Operator controls                                                   */
/* ------------------------------------------------------------------ */

export function pauseRun(run: WorkflowRunState, reason: string | null, actor: string | null, now: Date): boolean {
    if (isTerminalRunStatus(run.status) || run.status === 'compensating' || run.status === 'paused') return false;
    setRunStatus(run, 'paused', now, {
        type: 'run.paused',
        message: `Paused${actor ? ` by ${actor}` : ''}${reason ? `: ${reason}` : ''}`,
        payload: { actor, reason },
    });
    run.pausedAt = nowIso(now);
    run.pauseReason = reason;
    return true;
}

export function resumeRun(run: WorkflowRunState, actor: string | null, now: Date): boolean {
    if (run.status !== 'paused') return false;
    setRunStatus(run, 'running', now, {
        type: 'run.resumed',
        message: `Resumed${actor ? ` by ${actor}` : ''}`,
        payload: { actor },
    });
    run.pausedAt = null;
    run.pauseReason = null;
    return true;
}

export type RetryRunOutcome = { ok: true; stepId: string | null } | { ok: false; reason: string };

/**
 * Operator retry of a finished failure: re-queues every normal step that did not succeed, so the driver re-plans from
 * the same state. Instances that did not succeed go back to `retrying` (the regular retry action bumps their attempt,
 * which keeps the child job idempotency key unique); steps with nothing to restart go back to `pending`. History stays.
 */
export function retryFailedRun(
    run: WorkflowRunState,
    spec: WorkflowSpec,
    actor: string | null,
    now: Date,
): RetryRunOutcome {
    if (run.status !== 'failed' && run.status !== 'timed-out') {
        return { ok: false, reason: `Run ${run.id} is ${run.status}, not failed` };
    }

    const requeued: string[] = [];
    for (const step of spec.steps) {
        if (step.kind === 'compensation') continue;
        const state = run.steps[step.id];
        if (!state || state.status === 'succeeded') continue;
        // A branch whose condition was false stays skipped; re-queuing it would only skip it again.
        if (state.status === 'skipped' && step.when && state.skippedReason?.startsWith('Condition is false')) continue;

        const restartable = state.instances.filter((instance) => instance.status !== 'succeeded');
        if (restartable.length > 0) {
            for (const instance of restartable) {
                instance.status = 'retrying';
                instance.nextAttemptAt = nowIso(now);
            }
            state.status = 'retrying';
            state.retryAt = nowIso(now);
        } else {
            state.status = 'pending';
            state.instances = [];
            state.outputs = {};
            state.approvals = [];
            state.attempts = 0;
            state.startedAt = null;
            state.retryAt = null;
            state.skippedReason = null;
            delete run.checks[step.id];
        }
        state.failure = null;
        state.finishedAt = null;
        requeued.push(step.id);
    }
    if (requeued.length === 0) return { ok: false, reason: `Run ${run.id} has no step left to retry` };

    const stepId = run.failure?.stepId ?? null;
    // Compensation already ran against the previous failure; a manual retry starts the normal flow again.
    run.compensation = null;
    run.failure = null;
    run.failureChildrenCancelledAt = null;
    run.gateBlockers = [];
    run.finishedAt = null;
    setRunStatus(run, 'running', now, {
        type: 'run.retried',
        message: `Retrying after failure${actor ? ` (by ${actor})` : ''}: ${requeued.join(', ')}`,
        payload: { actor, stepId, steps: requeued },
    });
    return { ok: true, stepId };
}

/** Steps parked by `beginRunFailure` were never decided; reopening them lets a manual recovery continue the flow. */
function reopenStepsSkippedByFailure(run: WorkflowRunState): void {
    for (const state of Object.values(run.steps)) {
        if (state.status !== 'skipped' || state.skippedReason !== 'The run failed') continue;
        state.status = 'pending';
        state.skippedReason = null;
        state.finishedAt = null;
    }
}

/** Dependents the driver skipped with `Dependency "x" …` are still viable once that step is retried. */
function reopenDependentsOf(run: WorkflowRunState, stepId: string): void {
    const reopened = new Set([stepId]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const [id, state] of Object.entries(run.steps)) {
            if (state.status !== 'skipped' || !state.skippedReason) continue;
            const match = /^Dependency "(.+)" (?:failed|did not run)$/.exec(state.skippedReason);
            if (!match || !reopened.has(match[1]!)) continue;
            state.status = 'pending';
            state.skippedReason = null;
            state.finishedAt = null;
            reopened.add(id);
            changed = true;
        }
    }
}

export type StepOutcome = { ok: true; stepId: string } | { ok: false; reason: string };

/**
 * Operator retry of ONE failed step: only its unfinished instances go back to `retrying`; every other step keeps its
 * state. Clears the run failure so the driver can advance, and refuses a run that already ended another way.
 */
export function retryStep(
    run: WorkflowRunState,
    spec: WorkflowSpec,
    stepId: string,
    actor: string | null,
    now: Date,
): StepOutcome {
    const step = spec.steps.find((candidate) => candidate.id === stepId);
    const state = run.steps[stepId];
    if (!step || !state) return { ok: false, reason: `Unknown step "${stepId}"` };
    if (step.kind === 'compensation') return { ok: false, reason: `Compensation step "${stepId}" cannot be retried on its own` };
    if (run.status !== 'failed' && run.status !== 'timed-out') {
        return { ok: false, reason: `Run ${run.id} is ${run.status}, not failed` };
    }
    if (state.status !== 'failed' && state.status !== 'cancelled') {
        return { ok: false, reason: `Step "${stepId}" is ${state.status}, not failed` };
    }

    const restartable = state.instances.filter((instance) => instance.status !== 'succeeded');
    if (restartable.length > 0) {
        for (const instance of restartable) {
            instance.status = 'retrying';
            instance.nextAttemptAt = nowIso(now);
            instance.finishedAt = null;
        }
        state.status = 'retrying';
        state.retryAt = nowIso(now);
    } else {
        state.status = 'pending';
        state.instances = [];
        state.outputs = {};
        state.approvals = [];
        state.attempts = 0;
        state.startedAt = null;
        state.retryAt = null;
    }
    state.failure = null;
    state.finishedAt = null;
    state.skippedReason = null;
    delete run.checks[stepId];

    reopenStepsSkippedByFailure(run);
    reopenDependentsOf(run, stepId);
    // Compensation already ran against the previous failure; a manual retry starts the normal flow again.
    run.compensation = null;
    run.failure = null;
    run.failureChildrenCancelledAt = null;
    run.gateBlockers = [];
    run.finishedAt = null;
    setRunStatus(run, 'running', now, {
        type: 'run.retried',
        message: `Retrying step "${stepId}"${actor ? ` (by ${actor})` : ''}`,
        payload: { actor, stepId },
    });
    return { ok: true, stepId };
}

/**
 * Operator skip of one failed step: marks it skipped with the reason, clears the run failure and lets the driver
 * continue. Dependents plan from a skipped dependency exactly as they do for a condition-skipped branch.
 */
export function skipStep(
    run: WorkflowRunState,
    spec: WorkflowSpec,
    stepId: string,
    reason: string | null,
    actor: string | null,
    now: Date,
): StepOutcome {
    const step = spec.steps.find((candidate) => candidate.id === stepId);
    const state = run.steps[stepId];
    if (!step || !state) return { ok: false, reason: `Unknown step "${stepId}"` };
    if (step.kind === 'compensation') return { ok: false, reason: `Compensation step "${stepId}" cannot be skipped` };
    if (run.status === 'succeeded' || run.status === 'cancelled') {
        return { ok: false, reason: `Run ${run.id} is already ${run.status}` };
    }
    if (run.compensation) return { ok: false, reason: `Run ${run.id} already ran its compensation steps` };
    if (state.status !== 'failed') return { ok: false, reason: `Step "${stepId}" is ${state.status}, not failed` };

    const why = reason?.trim() || 'Skipped by an operator';
    state.instances = state.instances.map((instance) => ({
        ...instance,
        status: instance.status === 'succeeded' ? instance.status : 'skipped',
        finishedAt: instance.finishedAt ?? nowIso(now),
        nextAttemptAt: null,
    }));
    state.status = 'skipped';
    state.skippedReason = why;
    state.failure = null;
    state.finishedAt = nowIso(now);
    state.retryAt = null;
    delete run.checks[stepId];

    reopenStepsSkippedByFailure(run);
    run.failure = null;
    run.failureChildrenCancelledAt = null;
    run.gateBlockers = [];
    run.finishedAt = null;
    appendEvent(run, {
        type: 'step.skipped',
        message: `Step "${stepId}" skipped${actor ? ` by ${actor}` : ''}: ${why}`,
        stepId,
        payload: { actor, reason: why },
    }, now);
    setRunStatus(run, 'running', now, {
        type: 'run.continued',
        message: `Continuing after skipping step "${stepId}"`,
        payload: { actor, stepId },
    });
    return { ok: true, stepId };
}

export function cancelRun(run: WorkflowRunState, reason: string | null, actor: string | null, now: Date): boolean {
    if (isTerminalRunStatus(run.status)) return false;
    for (const state of Object.values(run.steps)) {
        if (state.status === 'running' || state.status === 'retrying' || state.status === 'awaiting-approval') {
            state.status = 'cancelled';
            state.finishedAt = nowIso(now);
            state.instances = state.instances.map((instance) => ({
                ...instance,
                status: instance.status === 'succeeded' ? instance.status : 'cancelled',
                finishedAt: instance.finishedAt ?? nowIso(now),
                nextAttemptAt: null,
            }));
        } else if (state.status === 'pending') {
            state.status = 'skipped';
            state.skippedReason = 'The run was cancelled';
            state.finishedAt = nowIso(now);
        }
    }
    setRunStatus(run, 'cancelled', now, {
        type: 'run.cancelled',
        message: `Cancelled${actor ? ` by ${actor}` : ''}${reason ? `: ${reason}` : ''}`,
        payload: { actor, reason },
    });
    run.failure = { kind: 'cancelled', message: reason?.trim() || 'Cancelled by an operator', stepId: null, at: nowIso(now) };
    run.finishedAt = nowIso(now);
    return true;
}
