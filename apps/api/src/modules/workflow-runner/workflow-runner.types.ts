import type { AgentJobState } from '@/modules/agent-jobs/interfaces/agent-job-state';
import type {
    GateBlocker,
    SlaStatus,
    WorkflowFailureKind,
    WorkflowSpec,
    WorkflowStepKind,
    WorkflowTrigger,
} from '@agent-platform/api-contracts';

/** Documents that hold workflow definitions and their durable runs. */
export const WORKFLOW_KIND = 'workflow';
export const WORKFLOW_RUN_KIND = 'workflow-run';

/** Kept bounded: a run is durable state, not an unbounded log. */
export const RUN_EVENT_LIMIT = 500;

export type WorkflowRunStatus =
    | 'running'
    | 'paused'
    | 'waiting-approval'
    | 'waiting-gate'
    | 'compensating'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'timed-out';

export type WorkflowStepStatus =
    | 'pending'
    | 'running'
    | 'retrying'
    | 'awaiting-approval'
    | 'succeeded'
    | 'failed'
    | 'skipped'
    | 'cancelled';

export type WorkflowInstanceStatus = 'pending' | 'running' | 'retrying' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';

/** `cancelled` is an operator outcome and `rate_limit` is a retry category, not spec compensation triggers. */
export type WorkflowRunFailureKind = WorkflowFailureKind | 'cancelled' | 'rate_limit';

/**
 * Where a run's work happens. The workflow step supplies the prompt and the expected outputs; the source event
 * supplies the code host and ticket, exactly like an ordinary agent job.
 */
export interface WorkflowSourceEvent {
    sourcePlugin: string;
    repositoryFullName: string;
    codePlugin?: string | null;
    sourceScope?: string | null;
    issueNumber?: number | null;
    issueTitle?: string | null;
    issueUrl?: string | null;
    baseRef?: string | null;
    baseSha?: string | null;
    ownerId?: string | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    policySnapshot?: Record<string, unknown> | null;
    conversationId?: string | null;
    parentJobId?: string | null;
    role?: string | null;
    targetType?: 'issue' | 'pull_request' | 'release' | 'commits' | 'repository' | 'diff' | 'text' | 'task';
}

export interface WorkflowApprovalRecord {
    actor: string;
    role: string | null;
    decision: 'approve' | 'reject';
    comment: string | null;
    at: string;
}

export interface WorkflowFailure {
    kind: WorkflowRunFailureKind;
    message: string;
    stepId: string | null;
    at: string;
}

export interface WorkflowStepInstanceState {
    /** Stable within the run: the step id for a single instance, `<itemName>[<index>]` for fan-out. */
    key: string;
    index: number;
    value: unknown;
    status: WorkflowInstanceStatus;
    attempts: number;
    jobId: string | null;
    subRunId: string | null;
    outputs: Record<string, unknown>;
    startedAt: string | null;
    finishedAt: string | null;
    nextAttemptAt: string | null;
    failure: WorkflowFailure | null;
}

export interface WorkflowStepState {
    id: string;
    kind: WorkflowStepKind;
    status: WorkflowStepStatus;
    attempts: number;
    instances: WorkflowStepInstanceState[];
    outputs: Record<string, unknown>;
    approvals: WorkflowApprovalRecord[];
    startedAt: string | null;
    finishedAt: string | null;
    updatedAt: string;
    retryAt: string | null;
    failure: WorkflowFailure | null;
    skippedReason: string | null;
}

export interface WorkflowCompensationState {
    status: 'running' | 'succeeded' | 'failed';
    steps: string[];
    startedAt: string;
    finishedAt: string | null;
}

export interface WorkflowRunEvent {
    seq: number;
    type: string;
    message: string;
    stepId: string | null;
    at: string;
    payload?: Record<string, unknown>;
}

export interface WorkflowRunParent {
    runId: string;
    scope: string;
    stepId: string;
    instanceKey: string;
}

export interface WorkflowRunState {
    /** Document key in the `workflow-run` kind, also the run's public id. */
    id: string;
    /** Document scope the run is stored under. */
    runScope: string;
    /** The exact workflow document address and versions this run is pinned to. */
    workflow: {
        key: string;
        scope: string;
        /** Immutable document version, not the spec's own version field. */
        version: number;
        specId: string;
        specVersion: number;
        name: string;
    };
    /** Pinned snapshot: changing the workflow document never changes a running instance. */
    spec: WorkflowSpec;
    status: WorkflowRunStatus;
    trigger: WorkflowTrigger;
    source: WorkflowSourceEvent | null;
    inputs: Record<string, unknown>;
    actor: string | null;
    steps: Record<string, WorkflowStepState>;
    /** Results of `check` steps, keyed by step id; consumed by the publish gate. */
    checks: Record<string, boolean>;
    /** Declared workflow artifacts, filled as their source step succeeds. */
    artifacts: Record<string, unknown>;
    attempts: number;
    failure: WorkflowFailure | null;
    /** Set once the children of a failed run have been asked to cancel, so a poll does not repeat it. */
    failureChildrenCancelledAt: string | null;
    compensation: WorkflowCompensationState | null;
    gateBlockers: GateBlocker[];
    sla: SlaStatus | null;
    parent: WorkflowRunParent | null;
    events: WorkflowRunEvent[];
    revision: number;
    createdAt: string;
    updatedAt: string;
    startedAt: string;
    finishedAt: string | null;
    pausedAt: string | null;
    pauseReason: string | null;
}

export interface StartWorkflowInput {
    workflow: { scope?: string; key: string; version?: number };
    inputs?: Record<string, unknown>;
    trigger?: WorkflowTrigger;
    source?: WorkflowSourceEvent | null;
    actor?: string | null;
    /** Store the run elsewhere than the workflow document's scope. */
    runScope?: string;
    parent?: WorkflowRunParent | null;
    /** Internal: deterministic id for sub-workflow runs, so a retry cannot create the same child twice. */
    runId?: string;
}

export interface ChildJobEvent {
    jobId: string;
    /** An `AgentJobState` or one of its lower-case spellings. */
    state?: AgentJobState | string | null;
    outputs?: Record<string, unknown> | null;
    /** `rate_limit` lets a retry policy retry a throttled child. */
    failureKind?: WorkflowFailureKind | 'rate_limit' | null;
    message?: string | null;
}

export interface ApprovalDecisionInput {
    actor: string;
    decision: 'approve' | 'reject';
    /** Required when the step has more than one role requirement. */
    role?: string | null;
    comment?: string | null;
}

/** The run is returned exactly as it is stored: a document snapshot, not a live object. */
export type WorkflowRunView = WorkflowRunState;

/** A dot-free key for a sub-workflow run; hash keeps it inside the document-key limit. */
export type SubWorkflowRef = { scope: string | null; key: string; version: number | null };
