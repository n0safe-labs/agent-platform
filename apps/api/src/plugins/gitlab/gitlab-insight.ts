import type { CodeInsight, InsightCheckItem, InsightChecksReport, InsightChecksState, InsightCommit, InsightPullRequestDetail, InsightPullRequestSummary, InsightRelease } from '@agent-platform/plugin-sdk';
import { GitlabError, type GitlabClient, type GitlabMergeRequest } from './gitlab.client';

const BODY_LIMIT = 1500;

function mrState(mr: GitlabMergeRequest): InsightPullRequestSummary['state'] {
    return mr.state === 'opened' ? 'open' : mr.state === 'merged' ? 'merged' : 'closed';
}

function pipelineState(status: string | undefined): InsightChecksState | null {
    if (!status) return null;
    if (status === 'success') return 'success';
    if (status === 'failed' || status === 'canceled' || status === 'canceling') return 'failure';
    if (status === 'skipped' || status === 'manual') return 'none';
    return 'pending';
}

function jobStatus(job: { status: string; allow_failure?: boolean }): InsightCheckItem['status'] {
    if (job.status === 'success') return 'success';
    if (job.status === 'failed') return job.allow_failure ? 'skipped' : 'failure';
    if (job.status === 'canceled' || job.status === 'canceling') return 'failure';
    if (job.status === 'skipped' || job.status === 'manual') return 'skipped';
    return 'pending';
}

/** A project or ref GitLab does not know is "nothing to say", not an error. */
async function orNull<T>(call: () => Promise<T>): Promise<T | null> {
    try {
        return await call();
    } catch (error) {
        if (error instanceof GitlabError && error.status === 404) return null;
        throw error;
    }
}

/** Read-only repository insight over GitLab's REST API: merge requests, commits, releases, branches and pipelines. */
export class GitlabInsight implements CodeInsight {
    constructor(private readonly client: () => Promise<GitlabClient>) {}

    private summarize(mr: GitlabMergeRequest): InsightPullRequestSummary {
        return {
            number: mr.iid,
            title: mr.title,
            author: mr.author?.username ?? '',
            state: mrState(mr),
            draft: Boolean(mr.draft ?? mr.work_in_progress),
            updatedAt: mr.updated_at,
            url: mr.web_url,
            headRef: mr.source_branch,
            baseRef: mr.target_branch,
            checks: pipelineState(mr.head_pipeline?.status),
            labels: mr.labels ?? [],
        };
    }

    async listPullRequests(input: { repository: string; state?: 'open' | 'closed' | 'all'; limit?: number; author?: string; query?: string }): Promise<InsightPullRequestSummary[]> {
        const client = await this.client();
        const state = input.state === 'closed' ? 'closed' : input.state === 'all' ? 'all' : 'opened';
        const list = await orNull(() => client.listMergeRequests(input.repository, { state, per_page: Math.min(input.limit ?? 15, 100), author_username: input.author?.replace(/^@/, ''), search: input.query }));
        return (list ?? []).map((mr) => this.summarize(mr));
    }

    async getPullRequest(input: { repository: string; number: number }): Promise<InsightPullRequestDetail | null> {
        const client = await this.client();
        const mr = await orNull(() => client.mergeRequest(input.repository, input.number));
        if (!mr) return null;
        const changes = Number(mr.changes_count);
        return {
            ...this.summarize(mr),
            body: (mr.description ?? '').slice(0, BODY_LIMIT),
            additions: null,
            deletions: null,
            changedFiles: Number.isFinite(changes) && mr.changes_count ? changes : null,
            commits: null,
            headSha: mr.diff_refs?.head_sha ?? mr.sha ?? null,
            baseSha: mr.diff_refs?.base_sha ?? null,
            mergeable: mr.merge_status === 'can_be_merged' ? true : mr.merge_status === 'cannot_be_merged' ? false : null,
            reviewers: (mr.reviewers ?? []).map((reviewer) => reviewer.username ?? '').filter(Boolean),
        };
    }

    async listCommits(input: { repository: string; ref?: string; limit?: number; since?: string; path?: string }): Promise<InsightCommit[]> {
        const client = await this.client();
        const list = await orNull(() => client.listCommits(input.repository, { ref_name: input.ref, since: input.since, path: input.path, per_page: Math.min(input.limit ?? 20, 100) }));
        return (list ?? []).map((commit) => ({
            sha: commit.id,
            message: (commit.title ?? commit.message ?? '').split('\n')[0].slice(0, 300),
            author: commit.author_name ?? '',
            date: commit.committed_date ?? commit.created_at ?? '',
            url: commit.web_url ?? '',
        }));
    }

    async listReleases(input: { repository: string; limit?: number }): Promise<InsightRelease[]> {
        const client = await this.client();
        const list = await orNull(() => client.listReleases(input.repository, Math.min(input.limit ?? 15, 100)));
        return (list ?? []).map((release) => ({
            tag: release.tag_name,
            name: release.name || release.tag_name,
            date: release.released_at ?? release.created_at ?? '',
            prerelease: Boolean(release.upcoming_release),
            url: release._links?.self ?? `${client.base}/${input.repository}/-/releases/${encodeURIComponent(release.tag_name)}`,
        }));
    }

    async listBranches(input: { repository: string; query?: string; limit?: number }): Promise<string[]> {
        const client = await this.client();
        const list = await orNull(() => client.searchBranches(input.repository, input.query, Math.min(input.limit ?? 30, 100)));
        return (list ?? []).map((branch) => branch.name);
    }

    async checksFor(input: { repository: string; ref: string }): Promise<InsightChecksReport | null> {
        const client = await this.client();
        const pipeline = (await orNull(() => client.listPipelines(input.repository, input.ref)))?.[0];
        if (!pipeline) return { ref: input.ref, state: 'none', items: [] };
        const jobs = (await orNull(() => client.pipelineJobs(input.repository, pipeline.id))) ?? [];
        const items: InsightCheckItem[] = jobs.map((job) => ({
            name: job.stage ? `${job.stage}: ${job.name}` : job.name,
            status: jobStatus(job),
            url: job.web_url ?? null,
            summary: job.status === 'failed' && job.failure_reason ? job.failure_reason.slice(0, 160) : null,
        }));
        const state: InsightChecksState = !items.length
            ? (pipelineState(pipeline.status) ?? 'none')
            : items.some((item) => item.status === 'failure') ? 'failure' : items.some((item) => item.status === 'pending') ? 'pending' : 'success';
        return { ref: input.ref, state, items };
    }
}
