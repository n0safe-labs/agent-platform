/**
 * What the platform can tell about a repository without cloning it: pull requests, commits, releases, branches, checks.
 * Hosts answer through their plugins (`CodeGateway.insight`); this is the host-independent shape the assistant, the dashboard
 * and the CI follow-up use. Everything here is read-only and holds no credentials.
 */
export type ChecksState = 'success' | 'failure' | 'pending' | 'none';

export interface PullRequestSummary {
    number: number;
    title: string;
    author: string;
    state: 'open' | 'closed' | 'merged';
    draft: boolean;
    /** ISO time of the last update. */
    updatedAt: string;
    url: string;
    headRef: string;
    baseRef: string;
    /** Combined state of the checks on the head commit; null when the host did not say. */
    checks: ChecksState | null;
    labels: string[];
}

export interface PullRequestDetail extends PullRequestSummary {
    /** The description, cut to a readable length. */
    body: string;
    additions: number | null;
    deletions: number | null;
    changedFiles: number | null;
    commits: number | null;
    headSha: string | null;
    baseSha: string | null;
    mergeable: boolean | null;
    reviewers: string[];
}

export interface CommitSummary {
    sha: string;
    message: string;
    author: string;
    date: string;
    url: string;
}

export interface ReleaseSummary {
    tag: string;
    name: string;
    date: string;
    prerelease: boolean;
    url: string;
}

export interface CheckItem {
    name: string;
    status: 'success' | 'failure' | 'pending' | 'skipped';
    url: string | null;
    /** A short line from the host (a failing step), when it gives one. */
    summary: string | null;
}

export interface ChecksReport {
    ref: string;
    state: ChecksState;
    items: CheckItem[];
}

export interface RepositoryRef {
    /** `owner/name` (or the host's own path). */
    repository: string;
    /** Which code host plugin; omitted = the one that owns the repository. */
    codePlugin?: string;
}

/** What `InsightsService` offers (implemented in modules/insights/insights.service.ts; hosts implement `CodeInsight`). */
export interface Insights {
    listPullRequests(input: RepositoryRef & { state?: 'open' | 'closed' | 'all'; limit?: number; author?: string; query?: string }): Promise<PullRequestSummary[]>;
    getPullRequest(input: RepositoryRef & { number: number }): Promise<PullRequestDetail | null>;
    listCommits(input: RepositoryRef & { ref?: string; limit?: number; since?: string; path?: string }): Promise<CommitSummary[]>;
    listReleases(input: RepositoryRef & { limit?: number }): Promise<ReleaseSummary[]>;
    listBranches(input: RepositoryRef & { query?: string; limit?: number }): Promise<string[]>;
    checksFor(input: RepositoryRef & { ref: string }): Promise<ChecksReport | null>;
}
