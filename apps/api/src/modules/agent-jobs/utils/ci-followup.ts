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

