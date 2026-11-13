import type { Octokit } from '@octokit/rest';
import type {
    CodeInsight,
    InsightChecksReport,
    InsightChecksState,
    InsightCheckItem,
    InsightCommit,
    InsightPullRequestDetail,
    InsightPullRequestSummary,
    InsightRelease,
    ScopeHint,
} from '@agent-platform/plugin-sdk';

const BODY_LIMIT = 1500;
const CHECKS_BUDGET_MS = 4000;
const CHECKS_CONCURRENCY = 4;
const CHECKS_MAX_PULLS = 15;

type Client = (repositoryFullName: string, hint?: ScopeHint) => Promise<Octokit>;

function split(repository: string): { owner: string; repo: string } {
    const [owner, repo] = repository.split('/');
    return { owner, repo };
}

function firstLine(text: string | null | undefined, max = 160): string | null {
    const line = (text ?? '').split('\n').map((part) => part.trim()).find(Boolean);
    return line ? line.slice(0, max) : null;
}

const FAILING = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale', 'error']);
const PENDING = new Set(['queued', 'in_progress', 'pending', 'waiting', 'requested']);

interface RawCheckRun {
    name: string;
    status?: string | null;
    conclusion?: string | null;
    html_url?: string | null;
    details_url?: string | null;
    output?: { title?: string | null; summary?: string | null } | null;
}
interface RawStatus {
    context: string;
    state: string;
    description?: string | null;
    target_url?: string | null;
}

/** Folds GitHub check runs and legacy commit statuses into one report. */
export function foldChecks(ref: string, runs: RawCheckRun[], statuses: RawStatus[]): InsightChecksReport {
    const items: InsightCheckItem[] = [];
    for (const run of runs) {
        const raw = run.status === 'completed' ? (run.conclusion ?? 'neutral') : (run.status ?? 'pending');
        const status: InsightCheckItem['status'] = FAILING.has(raw) ? 'failure' : PENDING.has(raw) ? 'pending' : raw === 'success' ? 'success' : 'skipped';
        items.push({ name: run.name, status, url: run.html_url ?? run.details_url ?? null, summary: firstLine(run.output?.title) ?? firstLine(run.output?.summary) });
    }
    for (const entry of statuses) {
        const status: InsightCheckItem['status'] = FAILING.has(entry.state) ? 'failure' : PENDING.has(entry.state) ? 'pending' : 'success';
        items.push({ name: entry.context, status, url: entry.target_url ?? null, summary: firstLine(entry.description) });
    }
    const state: InsightChecksState = !items.length ? 'none' : items.some((item) => item.status === 'failure') ? 'failure' : items.some((item) => item.status === 'pending') ? 'pending' : 'success';
    return { ref, state, items };
}

interface RawPull {
    number: number;
    title: string;
    user?: { login?: string } | null;
    state: string;
    merged_at?: string | null;
    draft?: boolean;
    updated_at: string;
    html_url: string;
    head: { ref: string; sha?: string };
    base: { ref: string; sha?: string };
    labels?: Array<string | { name?: string }>;
}

function summarize(pull: RawPull, checks: InsightChecksState | null): InsightPullRequestSummary {
    return {
        number: pull.number,
        title: pull.title,
        author: pull.user?.login ?? '',
        state: pull.merged_at ? 'merged' : pull.state === 'open' ? 'open' : 'closed',
        draft: Boolean(pull.draft),
        updatedAt: pull.updated_at,
        url: pull.html_url,
        headRef: pull.head.ref,
        baseRef: pull.base.ref,
        checks,
        labels: (pull.labels ?? []).map((label) => (typeof label === 'string' ? label : (label.name ?? ''))).filter(Boolean),
    };
}

/** Read-only repository insight through the same installation-authenticated Octokit the review publisher uses. Single page only. */
export class GithubInsight implements CodeInsight {
    constructor(
        private readonly client: Client,
        private readonly now: () => number = Date.now,
    ) {}

    async listPullRequests(input: { repository: string; state?: 'open' | 'closed' | 'all'; limit?: number; author?: string; query?: string }, hint?: ScopeHint): Promise<InsightPullRequestSummary[]> {
        const octokit = await this.client(input.repository, hint);
        const limit = input.limit ?? 15;
        const filtered = Boolean(input.author || input.query);
        const response = await octokit.rest.pulls.list({ ...split(input.repository), state: input.state ?? 'open', sort: 'updated', direction: 'desc', per_page: filtered ? 100 : Math.min(limit, 100) });
        let pulls = response.data as unknown as RawPull[];
        if (input.author) {
            const author = input.author.replace(/^@/, '').toLowerCase();
            pulls = pulls.filter((pull) => (pull.user?.login ?? '').toLowerCase() === author);
        }
        if (input.query) {
            const query = input.query.toLowerCase();
            pulls = pulls.filter((pull) => pull.title.toLowerCase().includes(query));
        }
        pulls = pulls.slice(0, limit);
        const checks = new Map<number, InsightChecksState>();
        if (limit <= CHECKS_MAX_PULLS) {
            const queue = pulls.slice(0, CHECKS_MAX_PULLS).filter((pull) => pull.head.sha);
            const deadline = this.now() + CHECKS_BUDGET_MS;
            let next = 0;
            const worker = async () => {
                while (next < queue.length && this.now() < deadline) {
                    const pull = queue[next++];
                    try {
                        const report = await this.withBudget(this.checks(octokit, input.repository, pull.head.sha!), deadline);
                        if (report) checks.set(pull.number, report.state);
                    } catch {
                        // checks are a convenience: the row stays, with an unknown state
                    }
                }
            };
            await Promise.all(Array.from({ length: Math.min(CHECKS_CONCURRENCY, queue.length) }, worker));
        }
        return pulls.map((pull) => summarize(pull, checks.get(pull.number) ?? null));
    }

    private withBudget<T>(promise: Promise<T>, deadline: number): Promise<T | null> {
        const left = Math.max(0, deadline - this.now());
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), left);
        });
        return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    }

    async getPullRequest(input: { repository: string; number: number }, hint?: ScopeHint): Promise<InsightPullRequestDetail | null> {
        const octokit = await this.client(input.repository, hint);
        let pull: RawPull & {
            body?: string | null;
            additions?: number;
            deletions?: number;
            changed_files?: number;
            commits?: number;
            mergeable?: boolean | null;
            requested_reviewers?: Array<{ login?: string }> | null;
        };
        try {
            pull = (await octokit.rest.pulls.get({ ...split(input.repository), pull_number: input.number })).data as never;
        } catch (error) {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
        }
        const report = pull.head.sha ? await this.checks(octokit, input.repository, pull.head.sha).catch(() => null) : null;
        return {
            ...summarize(pull, report?.state ?? null),
            body: (pull.body ?? '').slice(0, BODY_LIMIT),
            additions: pull.additions ?? null,
            deletions: pull.deletions ?? null,
            changedFiles: pull.changed_files ?? null,
            commits: pull.commits ?? null,
            headSha: pull.head.sha ?? null,
            baseSha: pull.base.sha ?? null,
            mergeable: pull.mergeable ?? null,
            reviewers: (pull.requested_reviewers ?? []).map((reviewer) => reviewer.login ?? '').filter(Boolean),
        };
    }

    async listCommits(input: { repository: string; ref?: string; limit?: number; since?: string; path?: string }, hint?: ScopeHint): Promise<InsightCommit[]> {
        const octokit = await this.client(input.repository, hint);
        const response = await octokit.rest.repos.listCommits({
            ...split(input.repository),
            per_page: Math.min(input.limit ?? 20, 100),
            ...(input.ref ? { sha: input.ref } : {}),
            ...(input.since ? { since: input.since } : {}),
            ...(input.path ? { path: input.path } : {}),
        });
        return (response.data as unknown as Array<{ sha: string; html_url: string; author?: { login?: string } | null; commit: { message: string; author?: { name?: string; date?: string } | null } }>).map((entry) => ({
            sha: entry.sha,
            message: (entry.commit.message ?? '').split('\n')[0].slice(0, 300),
            author: entry.author?.login ?? entry.commit.author?.name ?? '',
            date: entry.commit.author?.date ?? '',
            url: entry.html_url,
        }));
    }

    async listReleases(input: { repository: string; limit?: number }, hint?: ScopeHint): Promise<InsightRelease[]> {
        const octokit = await this.client(input.repository, hint);
        const response = await octokit.rest.repos.listReleases({ ...split(input.repository), per_page: Math.min(input.limit ?? 15, 100) });
        return (response.data as unknown as Array<{ tag_name: string; name?: string | null; published_at?: string | null; created_at: string; prerelease: boolean; html_url: string }>).map((release) => ({
            tag: release.tag_name,
            name: release.name || release.tag_name,
            date: release.published_at ?? release.created_at,
            prerelease: release.prerelease,
            url: release.html_url,
        }));
    }

    async listBranches(input: { repository: string; query?: string; limit?: number }, hint?: ScopeHint): Promise<string[]> {
        const octokit = await this.client(input.repository, hint);
        const response = await octokit.rest.repos.listBranches({ ...split(input.repository), per_page: 100 });
        const query = input.query?.toLowerCase();
        return response.data
            .map((branch) => branch.name)
            .filter((name) => !query || name.toLowerCase().includes(query))
            .slice(0, input.limit ?? 30);
    }

    async checksFor(input: { repository: string; ref: string }, hint?: ScopeHint): Promise<InsightChecksReport | null> {
        const octokit = await this.client(input.repository, hint);
        try {
            return await this.checks(octokit, input.repository, input.ref);
        } catch (error) {
            // An unknown ref is "nothing to say", not a failure.
            const status = (error as { status?: number }).status;
            if (status === 404 || status === 422) return null;
            throw error;
        }
    }

    private async checks(octokit: Octokit, repository: string, ref: string): Promise<InsightChecksReport> {
        const target = { ...split(repository), ref };
        const [runs, combined] = await Promise.all([
            octokit.rest.checks.listForRef({ ...target, per_page: 100 }),
            // Legacy commit statuses: best effort, a token without `statuses` read still gets the check runs.
            octokit.rest.repos.getCombinedStatusForRef({ ...target, per_page: 100 }).catch(() => null),
        ]);
        return foldChecks(ref, (runs.data.check_runs ?? []) as unknown as RawCheckRun[], (combined?.data.statuses ?? []) as unknown as RawStatus[]);
    }
}
