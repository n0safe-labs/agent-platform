import { ACTIVE_STATES } from '../interfaces/agent-job-state';

/** Pure parts of the CI follow-up: which failures are worth another run, how rounds are counted, what the agent is told. */

export const CI_BRANCH_PREFIX = 'agent/';
/** A second delivery for the same branch within this window never starts a second run. */
export const CI_DEBOUNCE_MS = 2 * 60 * 1000;
/** Conclusions that mean "the checks failed" (a cancelled run is somebody's choice, not a failure). */
export const FAILING_CONCLUSIONS: readonly string[] = ['failure', 'timed_out'];

export const isAgentBranch = (branch: string | null | undefined): branch is string => typeof branch === 'string' && branch.startsWith(CI_BRANCH_PREFIX);

/** The pull request number at the end of its address (`.../pull/12`, `.../pulls/12`, `.../merge_requests/12`). */
export function prNumberFromUrl(url: string | null | undefined): number | null {
    const match = /\/(\d+)\/?(?:[?#].*)?$/.exec(url ?? '');
    return match ? Number.parseInt(match[1], 10) : null;
}

/** The slice of a job the chain logic reads. */
export interface ChainJob {
    id: string;
    trigger: string;
    state: string;
    branchName?: string | null;
    createdAt?: Date;
}

/** Follow-up rounds already spent on this chain (jobs started because checks failed). */
export const roundsUsed = (chain: readonly ChainJob[]): number => chain.filter((job) => job.trigger === 'ci_fix').length;

/** Not finished: waiting in the queue, running, or parked for an answer. */
export const hasActiveJob = (chain: readonly ChainJob[]): boolean => chain.some((job) => job.state === 'QUEUED' || (ACTIVE_STATES as readonly string[]).includes(job.state));

/** The job that last owned the branch (the one a follow-up continues from): newest with a recorded branch, else the root. */
export function branchOwner<T extends ChainJob>(chain: readonly T[], branch: string, root: T): T {
    const owners = chain.filter((job) => job.branchName === branch);
    owners.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
    return owners[0] ?? root;
}

export type SkipCode = 'not_agent_branch' | 'not_failure' | 'disabled' | 'pr_closed' | 'job_active' | 'rounds_exhausted' | 'debounced';

export type FollowUpDecision = { action: 'start'; round: number; max: number } | { action: 'skip'; code: SkipCode; reason: string };

export interface GateInput {
    branch: string;
    conclusion: string;
    enabled: boolean;
    maxRounds: number;
    /** Whether an open pull request still exists for the branch. */
    prOpen: boolean;
    chain: readonly ChainJob[];
    /** When a follow-up last started for this branch (ms), if ever. */
    lastStartedAt?: number | null;
    now: number;
}

/** The gates, in order. The first that fails wins and its reason is what people read on the job. */
export function decideFollowUp(input: GateInput): FollowUpDecision {
    const skip = (code: SkipCode, reason: string): FollowUpDecision => ({ action: 'skip', code, reason });
    if (!isAgentBranch(input.branch)) return skip('not_agent_branch', 'the branch was not created by an agent');
    if (!FAILING_CONCLUSIONS.includes(input.conclusion)) return skip('not_failure', `the checks ended as ${input.conclusion}`);
    if (!input.enabled) return skip('disabled', 'follow-up on failing checks is off for this project');
    if (!input.prOpen) return skip('pr_closed', 'the pull request is no longer open');
    if (hasActiveJob(input.chain)) return skip('job_active', 'an agent run on this pull request is still active');
    const used = roundsUsed(input.chain);
    if (used >= input.maxRounds) return skip('rounds_exhausted', `already followed up ${used} of ${input.maxRounds} rounds`);
    if (input.lastStartedAt != null && input.now - input.lastStartedAt < CI_DEBOUNCE_MS) return skip('debounced', 'a follow-up for this branch started less than 2 minutes ago');
    return { action: 'start', round: used + 1, max: input.maxRounds };
}

export type InvestigationSkipCode = 'agent_branch' | 'not_default_branch' | 'not_failure' | 'disabled' | 'already_running' | 'daily_cap';

export type InvestigationDecision = { action: 'start' } | { action: 'skip'; code: InvestigationSkipCode; reason: string };

export interface InvestigationGateInput {
    branch: string;
    defaultBranch?: string | null;
    conclusion: string;
    enabled: boolean;
    /** An investigation of this same workflow is already queued or running. */
    active: boolean;
    /** Automatic investigations this repository already started in the rolling day. */
    today: number;
    maxPerDay: number;
}

/** Automatic investigation of failures on the default branch. Never touches an agent branch: that is the follow-up's job. */
export function decideInvestigation(input: InvestigationGateInput): InvestigationDecision {
    const skip = (code: InvestigationSkipCode, reason: string): InvestigationDecision => ({ action: 'skip', code, reason });
    if (isAgentBranch(input.branch)) return skip('agent_branch', 'the branch was created by an agent');
    if (!input.defaultBranch || input.branch !== input.defaultBranch) return skip('not_default_branch', `the branch is not the default branch (${input.defaultBranch ?? 'unknown'})`);
    if (!FAILING_CONCLUSIONS.includes(input.conclusion)) return skip('not_failure', `the checks ended as ${input.conclusion}`);
    if (!input.enabled) return skip('disabled', 'automatic investigation of failing default-branch runs is off for this project');
    if (input.active) return skip('already_running', 'an investigation of this workflow is already queued or running');
    if (input.today >= input.maxPerDay) return skip('daily_cap', `already started ${input.today} of ${input.maxPerDay} investigations today`);
    return { action: 'start' };
}

/** What an investigator is told about a failing default-branch run. */
export function renderInvestigationPrompt(input: { name?: string | null; attempt?: number | null; conclusion: string; branch: string; headSha: string; runUrl?: string | null }): string {
    const label = input.name?.trim() || 'the workflow';
    const attempt = input.attempt && input.attempt > 1 ? ` (attempt ${input.attempt})` : '';
    return [
        `${label} failed${attempt} on the default branch ${input.branch} (commit ${input.headSha.slice(0, 12)}, conclusion ${input.conclusion}).`,
        input.runUrl ? `Run: ${input.runUrl}` : '',
        'Investigate why it failed with evidence: read the workflow file, the failing logs and the code it exercises. Explain the cause and say what to change. Do not modify the repository.',
        'Use `knowledge_write` to leave the durable findings in this project\'s Project notes.',
    ]
        .filter(Boolean)
        .join('\n\n');
}

export interface FailingCheck {
    name: string;
    summary?: string | null;
    url?: string | null;
}

const MAX_CHECKS = 15;
const MAX_SUMMARY = 600;

const oneLine = (text: string, max: number) => {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const checkLine = (check: FailingCheck) => `- ${oneLine(check.name, 120)}${check.summary ? `: ${oneLine(check.summary, MAX_SUMMARY)}` : ''}${check.url ? ` (${check.url})` : ''}`;

/** The task of a follow-up run: what failed, what to do, how many tries are left. */
export function renderFollowUpPrompt(input: { failing: readonly FailingCheck[]; round: number; max: number; branch: string; headSha: string; runUrl?: string | null }): string {
    const list = input.failing.length
        ? input.failing.slice(0, MAX_CHECKS).map(checkLine).join('\n') + (input.failing.length > MAX_CHECKS ? `\n- … and ${input.failing.length - MAX_CHECKS} more` : '')
        : `- The checks failed without naming a failing step${input.runUrl ? ` (${input.runUrl})` : ''}.`;
    return [
        `The checks failed on the pull request you opened (branch ${input.branch}, commit ${input.headSha.slice(0, 12)}). This is follow-up round ${input.round} of ${input.max}.`,
        `Failing checks:\n${list}`,
        input.runUrl && input.failing.length ? `Run: ${input.runUrl}` : '',
        'Fix the failures with the smallest change that makes them pass. Run the checks you can run here before finishing. Do not change unrelated files and do not weaken or delete tests to make them pass. Your changes are pushed to the same branch and pull request.',
    ]
        .filter(Boolean)
        .join('\n\n');
}

/** The one comment left when the last round did not fix it. */
export function renderGaveUpComment(input: { botName: string; max: number; failing: readonly FailingCheck[]; runUrl?: string | null }): string {
    const list = input.failing.length ? input.failing.slice(0, MAX_CHECKS).map(checkLine).join('\n') : `- the checks${input.runUrl ? ` (${input.runUrl})` : ''}`;
    return `${input.botName} stopped after ${input.max} follow-up ${input.max === 1 ? 'round' : 'rounds'}: these checks still fail and need a person.\n\n${list}`;
}

// ---------------------------------------------------------------- issue triage

/** What a triage job is told to answer. The block is strict so it can be parsed and applied in one click. */
export function renderTriagePrompt(input: { repositoryFullName: string; number: number; title: string; url?: string | null }): string {
    return [
        `Triage issue #${input.number} "${input.title}" in ${input.repositoryFullName}${input.url ? ` (${input.url})` : ''}.`,
        "Read the issue, its comments and the repository's labels and assignable people, then decide how it should be handled.",
        'Answer with exactly one block in this shape, and nothing else in it:',
        '<triage>',
        'priority: P0 | P1 | P2 | P3',
        'labels: comma, separated, labels',
        'assignee: one GitHub login, or none',
        'rationale: one or two sentences',
        '</triage>',
        'Do not modify the repository.',
    ].join('\n');
}

/** One key per issue revision: an issue whose revision was already triaged (by any path) is never triaged twice. */
export function triageRevisionKey(platform: string, repositoryFullName: string, number: number, revision: string): string {
    return `triage:${platform}:${repositoryFullName}:${number}:${revision}`;
}

/** The selection in the order it was made, with one entry per issue (a repeated number is dropped, keeping the first). */
export function bulkTriageOrder<T extends { number: number }>(issues: readonly T[]): T[] {
    const seen = new Set<number>();
    return issues.filter((issue) => {
        if (seen.has(issue.number)) return false;
        seen.add(issue.number);
        return true;
    });
}

export type AutoTriageSkipCode = 'not_issue' | 'not_opened_or_edited' | 'disabled' | 'bot_author' | 'labels' | 'no_revision' | 'already_triaged' | 'daily_cap';

export type AutoTriageDecision = { action: 'start'; revision: string } | { action: 'skip'; code: AutoTriageSkipCode; reason: string };

export interface AutoTriageGateInput {
    /** The project setting `github.autoTriage`. */
    enabled: boolean;
    action: string;
    isPullRequest: boolean;
    /** The issue author is the bot itself (its App login or a connected speaking account). */
    botAuthor: boolean;
    labels: readonly string[];
    /** When non-empty, the issue must carry at least one of these labels. */
    requiredLabels: readonly string[];
    /** The issue's current revision, read from the host. Null when it could not be read. */
    revision: string | null;
    /** A triage job already exists for this exact revision. */
    alreadyTriaged: boolean;
    /** Automatic triage jobs this repository started in the rolling day. */
    today: number;
    maxPerDay: number;
}

/** Whether a newly opened or edited issue deserves one automatic triage. Off by default, bounded per repository per day. */
export function decideAutoTriage(input: AutoTriageGateInput): AutoTriageDecision {
    const skip = (code: AutoTriageSkipCode, reason: string): AutoTriageDecision => ({ action: 'skip', code, reason });
    if (input.isPullRequest) return skip('not_issue', 'it is a pull request, not an issue');
    if (input.action !== 'opened' && input.action !== 'edited') return skip('not_opened_or_edited', `it was ${input.action || 'changed'}, not opened or edited`);
    if (!input.enabled) return skip('disabled', 'automatic triage is off for this project');
    if (input.botAuthor) return skip('bot_author', 'the issue was authored by the bot');
    if (input.requiredLabels.length && !input.labels.some((label) => input.requiredLabels.includes(label))) {
        return skip('labels', `it carries none of the labels (${input.requiredLabels.join(', ')})`);
    }
    if (!input.revision) return skip('no_revision', 'its current revision could not be read');
    if (input.alreadyTriaged) return skip('already_triaged', `revision ${input.revision} was already triaged`);
    if (input.today >= input.maxPerDay) return skip('daily_cap', `already started ${input.today} of ${input.maxPerDay} automatic triages today`);
    return { action: 'start', revision: input.revision };
}

// ---------------------------------------------------------------- conflict resolution

/** One conflict-resolution run per repository, pull request and head commit. */
export function conflictJobKey(platform: string, repositoryFullName: string, number: number, headSha: string): string {
    return `conflict:${platform}:${repositoryFullName}:${number}:${headSha}`;
}

export type ConflictSkipCode = 'not_conflicted' | 'no_head_sha';

export type ConflictDecision = { action: 'start'; headSha: string } | { action: 'skip'; code: ConflictSkipCode; reason: string };

/** GitHub reports `mergeable: false` once it has computed the merge; null means "not computed yet", which is not a conflict. */
export function decideConflictResolution(input: { mergeable: boolean | null; headSha: string | null }): ConflictDecision {
    if (input.mergeable !== false) return { action: 'skip', code: 'not_conflicted', reason: input.mergeable === null ? 'the host has not decided yet whether it can merge' : 'the pull request does not conflict' };
    if (!input.headSha) return { action: 'skip', code: 'no_head_sha', reason: 'the head commit of the pull request could not be read' };
    return { action: 'start', headSha: input.headSha };
}

/** What the solver is told about a conflicting pull request. */
export function renderConflictPrompt(input: { repositoryFullName: string; number: number; title?: string | null; url?: string | null; baseRef?: string | null; headSha?: string | null }): string {
    return [
        `Resolve the merge conflicts on pull request #${input.number}${input.title ? ` "${input.title}"` : ''} in ${input.repositoryFullName}${input.url ? ` (${input.url})` : ''}.`,
        input.baseRef ? `It conflicts with the base branch ${input.baseRef}.` : 'It conflicts with its base branch.',
        input.headSha ? `Its head commit is ${input.headSha.slice(0, 12)}.` : '',
        'Fetch the base branch, merge it into the pull request branch and resolve every conflict with the smallest correct change. Keep the pull request intent and do not drop either side without a reason. Run the checks you can run here, then push to the same branch.',
    ]
        .filter(Boolean)
        .join('\n\n');
}

// ---------------------------------------------------------------- auto-assign on label

/** One automatic solve per repository, issue and revision (the issue's `updatedAt`). */
export function autoAssignJobKey(platform: string, repositoryFullName: string, number: number, revision: string): string {
    return `auto-assign:${platform}:${repositoryFullName}:${number}:${revision}`;
}

export type AutoAssignSkipCode = 'disabled' | 'not_labeled' | 'wrong_label' | 'not_issue' | 'bot_author' | 'no_assignee' | 'no_revision' | 'already_started' | 'daily_cap';

export type AutoAssignDecision = { action: 'assign'; revision: string; assignee: string } | { action: 'skip'; code: AutoAssignSkipCode; reason: string };

export interface AutoAssignGateInput {
    /** The project setting `github.autoAssignLabel`; empty means off. */
    label: string;
    action: string;
    /** The label the host says was applied. */
    appliedLabel: string | null;
    isPullRequest: boolean;
    /** The issue author is the bot itself. */
    botAuthor: boolean;
    /** The login to assign (the bot's assignable account). */
    assignee: string | null;
    /** The issue's current revision, read from the host. Null when it could not be read. */
    revision: string | null;
    /** A solve job already exists for this exact revision. */
    alreadyStarted: boolean;
    /** Automatic assignment jobs this repository started in the rolling day. */
    today: number;
    maxPerDay: number;
}

/** Applying the configured label hands the issue to the bot once, bounded per repository per day. */
export function decideAutoAssign(input: AutoAssignGateInput): AutoAssignDecision {
    const skip = (code: AutoAssignSkipCode, reason: string): AutoAssignDecision => ({ action: 'skip', code, reason });
    if (!input.label.trim()) return skip('disabled', 'automatic assignment is off for this project');
    if (input.action !== 'labeled') return skip('not_labeled', `it was ${input.action || 'changed'}, not labeled`);
    if (input.appliedLabel !== input.label) return skip('wrong_label', `the applied label is ${input.appliedLabel ?? 'none'}, not ${input.label}`);
    if (input.isPullRequest) return skip('not_issue', 'it is a pull request, not an issue');
    if (input.botAuthor) return skip('bot_author', 'the issue was authored by the bot');
    if (!input.assignee) return skip('no_assignee', 'the bot has no assignable account');
    if (!input.revision) return skip('no_revision', 'its current revision could not be read');
    if (input.alreadyStarted) return skip('already_started', `revision ${input.revision} already has a solve job`);
    if (input.today >= input.maxPerDay) return skip('daily_cap', `already started ${input.today} of ${input.maxPerDay} automatic assignments today`);
    return { action: 'assign', revision: input.revision, assignee: input.assignee };
}

/** What the solver is told when a label handed it an issue. */
export function renderAutoAssignPrompt(input: { repositoryFullName: string; number: number; title: string; url?: string | null }): string {
    return [
        `Solve issue #${input.number} "${input.title}" in ${input.repositoryFullName}${input.url ? ` (${input.url})` : ''}.`,
        'It was handed to you by its label. Read the issue and its comments, make the smallest correct change, run the relevant checks, and open a pull request that explains the fix.',
    ].join('\n');
}

// ---------------------------------------------------------------- merge queue

/** A queue is small on purpose: each entry is one open pull request waiting for its turn. */
export const MERGE_QUEUE_MAX = 20;

/** PR numbers in order: positive integers, deduplicated (first wins) and bounded. */
export function normalizeMergeQueue(raw: readonly unknown[]): number[] {
    const seen = new Set<number>();
    const out: number[] = [];
    for (const entry of raw) {
        const number = typeof entry === 'number' ? entry : Number(String(entry).trim());
        if (!Number.isInteger(number) || number <= 0 || seen.has(number)) continue;
        seen.add(number);
        out.push(number);
        if (out.length >= MERGE_QUEUE_MAX) break;
    }
    return out;
}

export const addToMergeQueue = (queue: readonly number[], number: number): number[] => normalizeMergeQueue([...normalizeMergeQueue(queue), number]);

export const removeFromMergeQueue = (queue: readonly number[], number: number): number[] => normalizeMergeQueue(queue).filter((entry) => entry !== number);

/** Move one PR to `toIndex` (0 = head). A number not in the queue is left alone. */
export function moveInMergeQueue(queue: readonly number[], number: number, toIndex: number): number[] {
    const current = normalizeMergeQueue(queue);
    if (!current.includes(number)) return current;
    const rest = current.filter((entry) => entry !== number);
    const index = Math.min(rest.length, Math.max(0, Number.isFinite(toIndex) ? Math.trunc(toIndex) : rest.length));
    rest.splice(index, 0, number);
    return rest;
}

export type MergeQueueChecks = 'success' | 'failure' | 'pending' | 'none' | null;

export type MergeQueueHeadDecision =
    | { action: 'empty' }
    | { action: 'wait'; reason: string }
    | { action: 'stop'; reason: string }
    | { action: 'drop'; reason: string }
    | { action: 'merge'; number: number };

/** The head of the queue decides the whole queue: merge only when GitHub says it can and its checks are green. */
export function decideQueueHead(input: { queue: readonly number[]; mergeable: boolean | null; checks: MergeQueueChecks; state?: 'open' | 'closed' | 'merged' | null }): MergeQueueHeadDecision {
    const head = input.queue[0];
    if (!head) return { action: 'empty' };
    if (input.state === 'merged') return { action: 'drop', reason: `#${head} is already merged` };
    if (input.state === 'closed') return { action: 'stop', reason: `#${head} is closed` };
    if (input.mergeable === false) return { action: 'stop', reason: `#${head} conflicts with its base branch` };
    if (input.mergeable === null) return { action: 'wait', reason: `#${head} has no mergeability answer yet` };
    if (input.checks === 'failure') return { action: 'stop', reason: `checks failed on #${head}` };
    if (input.checks === 'pending' || input.checks === null) return { action: 'wait', reason: `checks are still running on #${head}` };
    return { action: 'merge', number: head };
}

/** The queue entry's state for the dashboard (read from the host's pull request detail). */
export type MergeQueueEntryStatus = 'ready' | 'waiting' | 'conflict' | 'checks_failing' | 'closed' | 'merged' | 'unknown';

export function mergeQueueEntryStatus(input: { state?: 'open' | 'closed' | 'merged' | null; mergeable: boolean | null; checks: MergeQueueChecks }): MergeQueueEntryStatus {
    if (input.state === 'merged') return 'merged';
    if (input.state === 'closed') return 'closed';
    if (input.mergeable === false) return 'conflict';
    if (input.checks === 'failure') return 'checks_failing';
    if (input.mergeable === null || input.checks === 'pending' || input.checks === null) return 'waiting';
    return 'ready';
}

// ---------------------------------------------------------------- review SLA

export interface ReviewSlaJob {
    number: number;
    title?: string | null;
    jobId: string;
    createdAt: Date;
}

export interface ReviewSlaRow {
    number: number;
    title: string;
    jobId: string;
    createdAt: string;
    ageHours: number;
    overdue: boolean;
}

/** The newest review job per pull request, with its age; overdue means strictly older than the threshold. */
export function reviewSlaRows(jobs: readonly ReviewSlaJob[], thresholdHours: number, now: number = Date.now()): ReviewSlaRow[] {
    const latest = new Map<number, ReviewSlaJob>();
    for (const job of jobs) {
        const current = latest.get(job.number);
        if (!current || job.createdAt.getTime() > current.createdAt.getTime()) latest.set(job.number, job);
    }
    return [...latest.values()]
        .map((job) => {
            const ageHours = Math.max(0, Math.round(((now - job.createdAt.getTime()) / 3_600_000) * 10) / 10);
            return { number: job.number, title: job.title?.trim() || `pull request #${job.number}`, jobId: job.jobId, createdAt: job.createdAt.toISOString(), ageHours, overdue: ageHours > thresholdHours };
        })
        .sort((a, b) => b.ageHours - a.ageHours);
}

// ---------------------------------------------------------------- issue lifecycle

export type LifecycleStageId = 'triage' | 'assigned' | 'job' | 'pull_request' | 'merged';
export type LifecycleStageState = 'done' | 'active' | 'pending';

export interface LifecycleStage {
    id: LifecycleStageId;
    label: string;
    state: LifecycleStageState;
}

export interface LifecycleJob {
    role: string;
    state: string;
    pullRequestUrl?: string | null;
}

const STAGE_LABELS: Record<LifecycleStageId, string> = {
    triage: 'Triage',
    assigned: 'Assigned',
    job: 'Job',
    pull_request: 'Pull request',
    merged: 'Merged',
};

const isActiveState = (state: string): boolean => state === 'QUEUED' || (ACTIVE_STATES as readonly string[]).includes(state);

/** The furthest state of a set of jobs: done when one succeeded, active while one is unfinished. */
const stageOf = (jobs: readonly LifecycleJob[]): LifecycleStageState => {
    if (jobs.some((job) => job.state === 'SUCCEEDED')) return 'done';
    if (jobs.some((job) => isActiveState(job.state))) return 'active';
    return 'pending';
};

/** Read-only strip for the work-items UI: triage -> assigned -> job -> PR -> merged, derived from jobs and host state. */
export function deriveLifecycle(input: {
    jobs: readonly LifecycleJob[];
    assigned: boolean;
    /** The pull request the item produced, when one is known. */
    pullRequestState?: 'open' | 'closed' | 'merged' | null;
}): LifecycleStage[] {
    const triage = input.jobs.filter((job) => job.role === 'issue_triage');
    const work = input.jobs.filter((job) => job.role !== 'issue_triage');
    const hasPullRequest = Boolean(input.pullRequestState) || input.jobs.some((job) => Boolean(job.pullRequestUrl));
    return [
        { id: 'triage', label: STAGE_LABELS.triage, state: stageOf(triage) },
        { id: 'assigned', label: STAGE_LABELS.assigned, state: input.assigned ? 'done' : 'pending' },
        { id: 'job', label: STAGE_LABELS.job, state: stageOf(work) },
        { id: 'pull_request', label: STAGE_LABELS.pull_request, state: hasPullRequest ? 'done' : 'pending' },
        { id: 'merged', label: STAGE_LABELS.merged, state: input.pullRequestState === 'merged' ? 'done' : 'pending' },
    ];
}

