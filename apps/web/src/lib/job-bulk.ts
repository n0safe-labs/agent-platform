/** Pure eligibility and text for the job page's bulk actions: retry siblings, cancel children, copy the failure bundle. */
import { TERMINAL_STATES } from './format';

export type BulkJob = {
    id: string;
    state: string;
    sourceRef?: string | null;
    repositoryFullName?: string | null;
    issueTitle?: string | null;
    parentJobId?: string | null;
    failureKind?: string | null;
    failureMessage?: string | null;
};

export type BulkError = { name: string; message: string };

const title = (job: BulkJob): string => job.issueTitle ?? job.sourceRef ?? job.id;

/**
 * Retry targets are finished jobs, cancel targets are unfinished ones. The same rule as the list page, so the two bulk
 * bars never disagree.
 */
export const retryEligible = (job: Pick<BulkJob, 'state'>): boolean => TERMINAL_STATES.includes(job.state);
export const cancelEligible = (job: Pick<BulkJob, 'state'>): boolean => !TERMINAL_STATES.includes(job.state);

/** Sub-agent siblings share a parent; ordinary jobs that were retried share the source ref and repository. */
export function siblingsOf(job: BulkJob, rows: readonly BulkJob[]): BulkJob[] {
    return rows.filter((row) => {
        if (row.id === job.id) return false;
        if (job.parentJobId) return row.parentJobId === job.parentJobId;
        return Boolean(job.sourceRef) && row.sourceRef === job.sourceRef && row.repositoryFullName === job.repositoryFullName;
    });
}

/** Children of this job from a child list, so "cancel children" never needs another round trip. */
export const childrenOf = (jobId: string, rows: readonly BulkJob[]): BulkJob[] => rows.filter((row) => row.parentJobId === jobId);

export const bulkRetryTargets = (rows: readonly BulkJob[]): BulkJob[] => rows.filter(retryEligible);
export const bulkCancelTargets = (rows: readonly BulkJob[]): BulkJob[] => rows.filter(cancelEligible);

export type FailureBundleLinks = { jobUrl: string; pullRequestUrl?: string | null; issueUrl?: string | null; parentUrl?: string | null; childUrls?: string[] };

/**
 * The text behind "Copy failure bundle": what failed, the last errors, and every link someone needs to pick it up. No
 * secrets, no full tool output — the last errors are clipped by the caller.
 */
export function failureBundle(job: BulkJob, errors: readonly BulkError[] = [], links: FailureBundleLinks): string {
    const state = [job.state, job.failureKind].filter(Boolean).join(' · ');
    const lines = [
        `Job: ${title(job)}${job.sourceRef ? ` (${job.sourceRef})` : ''}`,
        `Repository: ${job.repositoryFullName ?? 'unknown'}`,
        `State: ${state || 'unknown'}`,
        `Failure: ${job.failureMessage?.trim() || 'no failure message recorded'}`,
    ];
    if (errors.length) {
        lines.push('', 'Last errors (most recent first):');
        for (const error of errors) lines.push(`- ${error.name || 'tool'}: ${(error.message || 'no output').replace(/\s+/g, ' ').trim().slice(0, 600)}`);
    }
    lines.push('', 'Links:', `- job: ${links.jobUrl}`);
    if (links.issueUrl) lines.push(`- ticket: ${links.issueUrl}`);
    if (links.pullRequestUrl) lines.push(`- pull/merge request: ${links.pullRequestUrl}`);
    if (links.parentUrl) lines.push(`- parent job: ${links.parentUrl}`);
    for (const url of links.childUrls ?? []) lines.push(`- sub-agent: ${url}`);
    return lines.join('\n');
}
