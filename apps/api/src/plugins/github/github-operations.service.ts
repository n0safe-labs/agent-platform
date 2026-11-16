import { Injectable, Optional } from '@nestjs/common';
import type {
    HostEvent,
    PlatformAssignableUser,
    PlatformAutoMergeState,
    PlatformBranchProtection,
    PlatformCheckAnnotations,
    PlatformCheckRun,
    PlatformCodeOwners,
    PlatformDiscussionTriage,
    PlatformDuplicateIssue,
    PlatformDeployment,
    PlatformFailedJobLogs,
    PlatformItemGraph,
    PlatformItemGraphEdge,
    PlatformItemGraphNode,
    PlatformIssueTemplate,
    PlatformIssueTemplateField,
    PlatformMilestone,
    PlatformOperations,
    PlatformOperationsOverview,
    PlatformPermissionMatrix,
    PlatformProjectBoard,
    PlatformProjectFieldValue,
    PlatformPullRequestReview,
    PlatformRelease,
    PlatformRepositoryPermissions,
    PlatformReviewThread,
    PlatformTriageItem,
    PlatformTriageResult,
    PlatformWebhookReplay,
    PlatformWorkflowJob,
    PlatformWorkflow,
} from '@agent-platform/plugin-sdk';
import { GitHubAppService } from './github-app.service';
import { GithubRepositoriesRepository } from './github-apps.repository';
import { BotService } from './bot.service';
import { parseGithubWebhook } from './webhook-parser';

const MAX = 8;

/** Where a CODEOWNERS file can live, in GitHub's own precedence order. */
const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];

const FIELD_TYPE: Record<string, string> = { TEXT: 'text', NUMBER: 'number', DATE: 'date', SINGLE_SELECT: 'single-select', ITERATION: 'iteration' };

/** Read-only operational surfaces of one repository. Every optional surface fails independently and is reported. */
@Injectable()
export class GithubOperationsService implements PlatformOperations {
    constructor(
        private readonly github: GitHubAppService,
        private readonly repositories: GithubRepositoriesRepository,
        @Optional() private readonly botService?: BotService,
    ) {}

    private async clientFor(repositoryFullName: string) {
        const repository = await this.repositories.findByFullName(repositoryFullName);
        if (!repository) throw new Error(`${repositoryFullName} is not accessible to this GitHub App`);
        const [owner, repo] = repository.fullName.split('/');
        if (!owner || !repo) throw new Error(`Invalid repository name ${repository.fullName}`);
        return { octokit: await this.github.installationClient(repository.installationId), owner, repo, repository };
    }

    async rerunFailedWorkflow(_ctx: unknown, repositoryFullName: string, runId: number): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: runId });
    }

    async rerunWorkflow(_ctx: unknown, repositoryFullName: string, runId: number): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.actions.reRunWorkflow({ owner, repo, run_id: runId });
    }

    async cancelWorkflow(_ctx: unknown, repositoryFullName: string, runId: number): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.actions.cancelWorkflowRun({ owner, repo, run_id: runId });
    }

    /** Releases with the state the release panel needs: draft and pre-release are separate from the name. */
    async listReleases(_ctx: unknown, repositoryFullName: string, limit = 10): Promise<PlatformRelease[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.repos.listReleases({ owner, repo, per_page: Math.min(Math.max(1, limit), 30) });
        return response.data.map(releaseOf);
    }

    /** Publish a release on a tag; a draft stays unpublished until someone publishes it on GitHub. */
    async createRelease(
        _ctx: unknown,
        repositoryFullName: string,
        input: { tag: string; name?: string | null; body?: string | null; draft: boolean; prerelease: boolean },
    ): Promise<PlatformRelease> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.repos.createRelease({
            owner,
            repo,
            tag_name: input.tag,
            ...(input.name ? { name: input.name } : {}),
            ...(input.body ? { body: input.body } : {}),
            draft: input.draft,
            prerelease: input.prerelease,
        });
        return releaseOf(response.data);
    }

    /** Deployments with the state of their latest status; a deployment row alone only says it was created. */
    async listDeployments(_ctx: unknown, repositoryFullName: string, limit = 10): Promise<PlatformDeployment[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.repos.listDeployments({ owner, repo, per_page: Math.min(Math.max(1, limit), 30) });
        return await Promise.all(
            response.data.map(async (deployment) => {
                const status = await octokit.rest.repos
                    .listDeploymentStatuses({ owner, repo, deployment_id: deployment.id, per_page: 1 })
                    .then((statuses) => statuses.data[0] ?? null)
                    .catch(() => null);
                return {
                    id: deployment.id,
                    environment: deployment.environment,
                    ref: deployment.ref,
                    state: status?.state ?? 'pending',
                    url: status?.environment_url ?? null,
                    createdAt: deployment.created_at,
                };
            }),
        );
    }

    async listWorkflows(_ctx: unknown, repositoryFullName: string): Promise<PlatformWorkflow[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.actions.listRepoWorkflows({ owner, repo, per_page: 100 });
        return response.data.workflows.map((workflow) => ({ id: workflow.id, name: workflow.name, path: workflow.path, state: workflow.state }));
    }

    /** Dispatch one workflow, then find the run GitHub started for that ref. The run lookup is best effort. */
    async dispatchWorkflow(
        _ctx: unknown,
        repositoryFullName: string,
        input: { workflowId: string; ref: string; inputs?: Record<string, string> },
    ): Promise<{ runId: number | null; url: string | null }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.actions.createWorkflowDispatch({
            owner,
            repo,
            workflow_id: input.workflowId,
            ref: input.ref,
            ...(input.inputs && Object.keys(input.inputs).length ? { inputs: input.inputs } : {}),
        });
        try {
            const runs = await octokit.rest.actions.listWorkflowRuns({ owner, repo, workflow_id: input.workflowId, branch: input.ref, per_page: 1 });
            const run = runs.data.workflow_runs[0];
            return run ? { runId: run.id, url: run.html_url ?? null } : { runId: null, url: null };
        } catch {
            // The dispatch itself succeeded; only the run's identity is unknown.
            return { runId: null, url: null };
        }
    }

    /** Move an issue to another repository of the same owner: GitHub refuses across owners. */
    async transferIssue(_ctx: unknown, repositoryFullName: string, number: number, targetRepository: string): Promise<{ url: string | null }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const [newOwner, newRepo] = targetRepository.split('/');
        if (!newOwner || !newRepo) throw new Error('The target repository must be owner/name');
        // Not in Octokit's generated methods: GitHub's issue transfer is only on the plain route.
        const response = await octokit.request({
            method: 'POST',
            url: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}/transfer`,
            new_owner: newOwner,
            new_repo: newRepo,
        });
        return { url: (response.data as { html_url?: string }).html_url ?? null };
    }

    /** Close first, then comment: a comment that lands on an already-closed item reads as an explanation, not a request. */
    async closeIssueWithComment(_ctx: unknown, repositoryFullName: string, number: number, kind: 'issue' | 'pull_request', body: string): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        if (kind === 'pull_request') await octokit.rest.pulls.update({ owner, repo, pull_number: number, state: 'closed' });
        else await octokit.rest.issues.update({ owner, repo, issue_number: number, state: 'closed' });
        await octokit.rest.issues.createComment({ owner, repo, issue_number: number, body });
    }

    async addIssueComment(_ctx: unknown, repositoryFullName: string, number: number, body: string): Promise<{ url: string | null }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.issues.createComment({ owner, repo, issue_number: number, body });
        return { url: response.data.html_url ?? null };
    }

    async revokePullRequestReview(_ctx: unknown, repositoryFullName: string, number: number): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const bot = await this.botService?.get().catch(() => null);
        const login = bot?.bot?.botLogin;
        if (!login) throw new Error('The bot account is not known, so its approval cannot be picked out');
        const reviews = await octokit.rest.pulls.listReviews({ owner, repo, pull_number: number, per_page: 100 });
        const mine = reviews.data.filter((review) => review.state === 'APPROVED' && review.user?.login === login);
        const latest = mine[mine.length - 1];
        if (!latest) throw new Error('The bot has not approved this pull request');
        // GitHub has no "unapprove": dismissing the bot's review withdraws the approval and reopens the review.
        await octokit.rest.pulls.dismissReview({ owner, repo, pull_number: number, review_id: latest.id, message: 'Approval withdrawn' });
    }

    async runJobs(_ctx: unknown, repositoryFullName: string, runId: number): Promise<PlatformWorkflowJob[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.actions.listJobsForWorkflowRun({ owner, repo, run_id: runId, per_page: 50 });
        return response.data.jobs.map((job) => ({
            id: job.id,
            name: job.name,
            status: job.status ?? 'unknown',
            conclusion: job.conclusion ?? null,
            startedAt: job.started_at ?? null,
            completedAt: job.completed_at ?? null,
            url: job.html_url ?? null,
            steps: (job.steps ?? []).map((step) => ({ number: step.number, name: step.name, status: step.status, conclusion: step.conclusion ?? null })),
        }));
    }

    async listCheckRuns(_ctx: unknown, repositoryFullName: string, ref: string): Promise<PlatformCheckRun[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.checks.listForRef({ owner, repo, ref, per_page: 100 });
        return response.data.check_runs.map((run) => ({
            id: run.id,
            name: run.name,
            state: run.status,
            conclusion: run.conclusion ?? null,
            url: run.html_url ?? run.details_url ?? null,
            summary: run.output?.title ?? run.output?.summary ?? null,
        }));
    }

    /** Annotations of one check run: file, line range, level and message. GitHub serves 100 per page. */
    async listCheckAnnotations(_ctx: unknown, repositoryFullName: string, checkRunId: number): Promise<PlatformCheckAnnotations> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.checks.listAnnotations({ owner, repo, check_run_id: checkRunId, per_page: 100 });
        const annotations = response.data.map((annotation) => ({
            file: annotation.path,
            line: annotation.start_line ?? annotation.end_line ?? 0,
            endLine: annotation.end_line ?? annotation.start_line ?? 0,
            level: annotation.annotation_level ?? 'notice',
            title: annotation.title ?? null,
            message: annotation.message ?? '',
        }));
        return {
            checkRunId,
            total: annotations.length,
            annotations,
            notes: annotations.length >= 100 ? ['Only the first 100 annotations are shown.'] : [],
        };
    }

    /**
     * The tail of the log of the job that failed (or the job named). Bounded on purpose: it goes into a prompt, and a
     * whole Actions log can be tens of megabytes.
     */
    async failedJobLogs(
        _ctx: unknown,
        repositoryFullName: string,
        runId: number,
        options: { jobId?: number; maxChars?: number } = {},
    ): Promise<PlatformFailedJobLogs> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const jobs = await octokit.rest.actions.listJobsForWorkflowRun({ owner, repo, run_id: runId, per_page: 50 });
        const job = options.jobId
            ? jobs.data.jobs.find((entry) => entry.id === options.jobId)
            : jobs.data.jobs.find((entry) => entry.conclusion === 'failure' || entry.conclusion === 'timed_out');
        if (!job) {
            throw new Error(options.jobId ? `Job ${options.jobId} is not part of run ${runId}` : `Run ${runId} has no failed job in its first 50 jobs`);
        }
        const maxChars = Math.min(Math.max(500, options.maxChars ?? 6000), 12_000);
        const response = await octokit.rest.actions.downloadJobLogsForWorkflowRun({ owner, repo, job_id: job.id });
        const text = typeof response.data === 'string' ? response.data : Buffer.from(response.data as ArrayBuffer).toString('utf8');
        const normalized = text.replace(/\r\n/g, '\n').trimEnd();
        const truncated = normalized.length > maxChars;
        return {
            jobId: job.id,
            jobName: job.name,
            jobUrl: job.html_url ?? null,
            excerpt: `${truncated ? '…\n' : ''}${truncated ? normalized.slice(-maxChars) : normalized}`,
            truncated,
            notes: truncated ? [`Only the last ${maxChars} characters of the job log are included.`] : [],
        };
    }

    async listPullRequestReviews(_ctx: unknown, repositoryFullName: string, limit = 5): Promise<PlatformPullRequestReview[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const pullRequests = await octokit.rest.pulls.list({ owner, repo, state: 'all', sort: 'updated', direction: 'desc', per_page: Math.min(Math.max(1, limit), 20) });
        const perPullRequest = await Promise.all(
            pullRequests.data.map(async (pull) => {
                const response = await octokit.rest.pulls.listReviews({ owner, repo, pull_number: pull.number, per_page: 10 });
                return response.data.map((review) => ({
                    number: pull.number,
                    title: pull.title,
                    author: review.user?.login ?? 'ghost',
                    state: review.state,
                    submittedAt: review.submitted_at ?? null,
                    body: (review.body ?? '').slice(0, 400),
                    url: review.html_url ?? pull.html_url,
                }));
            }),
        );
        return perPullRequest.flat();
    }

    async listReviewThreads(_ctx: unknown, repositoryFullName: string, number: number): Promise<PlatformReviewThread[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const data = await octokit.graphql<{
            repository: {
                pullRequest: {
                    reviewThreads: {
                        nodes: Array<{
                            id: string;
                            path: string;
                            line: number | null;
                            isResolved: boolean;
                            isOutdated: boolean;
                            comments: {
                                nodes: Array<{ id: string; databaseId: number | null; body: string; createdAt: string | null; url: string | null; author: { login: string } | null }>;
                            };
                        }>;
                    };
                } | null;
            } | null;
        }>(
            `query($owner: String!, $name: String!, $number: Int!) {
                repository(owner: $owner, name: $name) {
                    pullRequest(number: $number) {
                        reviewThreads(first: 50) {
                            nodes {
                                id path line isResolved isOutdated
                                comments(first: 50) {
                                    nodes { id databaseId body createdAt url author { login } }
                                }
                            }
                        }
                    }
                }
            }`,
            { owner, name: repo, number },
        );
        return (data.repository?.pullRequest?.reviewThreads.nodes ?? []).map((thread) => ({
            id: thread.id,
            path: thread.path,
            line: thread.line ?? null,
            resolved: Boolean(thread.isResolved),
            outdated: Boolean(thread.isOutdated),
            comments: (thread.comments.nodes ?? []).map((comment) => ({
                id: comment.id,
                databaseId: comment.databaseId ?? null,
                author: comment.author?.login ?? 'ghost',
                body: comment.body ?? '',
                createdAt: comment.createdAt ?? null,
                url: comment.url ?? null,
            })),
        }));
    }

    async replyToReviewThread(_ctx: unknown, repositoryFullName: string, threadId: string, body: string): Promise<{ url: string | null }> {
        const { octokit } = await this.clientFor(repositoryFullName);
        const data = await octokit.graphql<{ addPullRequestReviewThreadReply: { comment: { url: string | null } | null } | null }>(
            `mutation($threadId: ID!, $body: String!) {
                addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
                    comment { url }
                }
            }`,
            { threadId, body },
        );
        return { url: data.addPullRequestReviewThreadReply?.comment?.url ?? null };
    }

    async setReviewThreadResolved(_ctx: unknown, repositoryFullName: string, threadId: string, resolved: boolean): Promise<void> {
        const { octokit } = await this.clientFor(repositoryFullName);
        const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
        await octokit.graphql(`mutation($threadId: ID!) { ${mutation}(input: { threadId: $threadId }) { thread { id } } }`, { threadId });
    }

    async setIssueLabel(_ctx: unknown, repositoryFullName: string, issueNumber: number, label: string, action: 'add' | 'remove'): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        if (action === 'add') await octokit.rest.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: [label] });
        else await octokit.rest.issues.removeLabel({ owner, repo, issue_number: issueNumber, name: label });
    }

    async mergePullRequest(_ctx: unknown, repositoryFullName: string, pullNumber: number, input: { method: 'merge' | 'squash' | 'rebase'; title?: string | null; message?: string | null }): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        try {
            await octokit.rest.pulls.merge({
                owner,
                repo,
                pull_number: pullNumber,
                merge_method: input.method,
                ...(input.title ? { commit_title: input.title } : {}),
                ...(input.message ? { commit_message: input.message } : {}),
            });
        } catch (error) {
            // 405/409/422 mean GitHub refused; say why instead of echoing "not mergeable".
            const status = (error as { status?: number }).status;
            if (status !== 405 && status !== 409 && status !== 422) throw error;
            const pull = await octokit.rest.pulls.get({ owner, repo, pull_number: pullNumber }).catch(() => null);
            const data = pull?.data;
            if (data?.mergeable === false) throw new Error(`GitHub refuses to merge #${pullNumber}: it conflicts with ${data.base.ref}`);
            if (data?.mergeable === null) throw new Error(`GitHub has not finished checking whether #${pullNumber} can merge; try again in a moment`);
            if (data?.mergeable_state === 'blocked') {
                const response = await octokit.rest.checks.listForRef({ owner, repo, ref: data.head.sha, per_page: 100 }).catch(() => null);
                const failing = (response?.data.check_runs ?? [])
                    .filter((run) => run.status === 'completed' && run.conclusion !== 'success' && run.conclusion !== 'neutral' && run.conclusion !== 'skipped')
                    .map((run) => run.name);
                throw new Error(failing.length ? `GitHub refuses to merge: checks failing (${failing.slice(0, 5).join(', ')})` : 'GitHub refuses to merge: required reviews or checks are not satisfied');
            }
            throw new Error(messageOf(error));
        }
    }

    async setItemState(_ctx: unknown, repositoryFullName: string, itemNumber: number, kind: 'issue' | 'pull_request', state: 'open' | 'closed'): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        if (kind === 'pull_request') await octokit.rest.pulls.update({ owner, repo, pull_number: itemNumber, state });
        else await octokit.rest.issues.update({ owner, repo, issue_number: itemNumber, state });
    }

    async listAssignableUsers(_ctx: unknown, repositoryFullName: string): Promise<PlatformAssignableUser[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.issues.listAssignees({ owner, repo, per_page: 100 });
        return response.data.map((user) => ({ login: user.login, avatarUrl: user.avatar_url ?? null }));
    }

    async setItemAssignee(_ctx: unknown, repositoryFullName: string, itemNumber: number, login: string, action: 'add' | 'remove'): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const params = { owner, repo, issue_number: itemNumber, assignees: [login] };
        if (action === 'add') await octokit.rest.issues.addAssignees(params);
        else await octokit.rest.issues.removeAssignees(params);
    }

    async listMilestones(_ctx: unknown, repositoryFullName: string): Promise<PlatformMilestone[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.issues.listMilestones({ owner, repo, state: 'all', sort: 'due_on', direction: 'asc', per_page: 100 });
        return response.data.map((milestone) => ({ number: milestone.number, title: milestone.title, state: milestone.state, dueOn: milestone.due_on ?? null }));
    }

    async createIssue(
        _ctx: unknown,
        repositoryFullName: string,
        input: { title: string; body: string; labels?: string[]; assignee?: string; milestone?: number | null },
    ): Promise<{ number: number; url: string }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.issues.create({
            owner,
            repo,
            title: input.title,
            body: input.body,
            ...(input.labels?.length ? { labels: input.labels } : {}),
            ...(input.assignee ? { assignees: [input.assignee] } : {}),
            ...(input.milestone ? { milestone: input.milestone } : {}),
        });
        return { number: response.data.number, url: response.data.html_url };
    }

    /** Markdown templates and issue forms of `.github/ISSUE_TEMPLATE`, read one file at a time. */
    async listIssueTemplates(_ctx: unknown, repositoryFullName: string): Promise<PlatformIssueTemplate[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const listing = await octokit.rest.repos
            .getContent({ owner, repo, path: '.github/ISSUE_TEMPLATE' })
            .then((response) => response.data)
            .catch(() => null);
        if (!Array.isArray(listing)) return [];
        const files = listing.filter((entry) => entry.type === 'file' && /\.(ya?ml|md)$/i.test(entry.name) && !/^config\.ya?ml$/i.test(entry.name));
        const templates = await Promise.all(
            files.map(async (file) => {
                const content = await octokit.rest.repos
                    .getContent({ owner, repo, path: file.path })
                    .then((response) => {
                        const data = response.data as { content?: string } | Array<{ content?: string }>;
                        return !Array.isArray(data) && data.content ? Buffer.from(data.content, 'base64').toString('utf8') : null;
                    })
                    .catch(() => null);
                return content ? parseIssueTemplate(file.name, content) : null;
            }),
        );
        return templates.filter((template): template is PlatformIssueTemplate => template !== null).sort((a, b) => a.name.localeCompare(b.name));
    }

    /** Build the issue body from the template and the filled fields, then create it. */
    async createIssueFromTemplate(
        _ctx: unknown,
        repositoryFullName: string,
        input: { templateId: string; title?: string | null; fields?: Record<string, string>; labels?: string[] },
    ): Promise<{ number: number; url: string }> {
        const wanted = input.templateId.trim().toLowerCase();
        const template = (await this.listIssueTemplates(_ctx, repositoryFullName)).find((entry) => entry.id.toLowerCase() === wanted || entry.name.toLowerCase() === wanted);
        if (!template) throw new Error(`No issue template "${input.templateId}" in ${repositoryFullName}`);
        const title = input.title?.trim() || template.title?.trim() || template.name;
        const body = renderIssueTemplateBody(template, input.fields ?? {});
        const labels = [...new Set([...template.labels, ...(input.labels ?? [])])];
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.issues.create({ owner, repo, title, body, ...(labels.length ? { labels } : {}) });
        return { number: response.data.number, url: response.data.html_url };
    }

    /** Whether the pull request merges by itself, with the method GitHub will use. */
    async pullRequestAutoMerge(_ctx: unknown, repositoryFullName: string, number: number): Promise<PlatformAutoMergeState | null> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.pulls.get({ owner, repo, pull_number: number }).catch((error) => {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
        });
        return response ? autoMergeState(number, response.data) : null;
    }

    /** GitHub exposes auto-merge through GraphQL only; the REST read gives the node id and the resulting state. */
    async setPullRequestAutoMerge(
        _ctx: unknown,
        repositoryFullName: string,
        number: number,
        input: { enabled: boolean; method?: 'merge' | 'squash' | 'rebase' },
    ): Promise<PlatformAutoMergeState> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const pull = await octokit.rest.pulls.get({ owner, repo, pull_number: number });
        if (input.enabled) {
            await octokit.graphql(
                `mutation($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!) {
                    enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, mergeMethod: $mergeMethod }) { pullRequest { number } }
                }`,
                { pullRequestId: pull.data.node_id, mergeMethod: (input.method ?? 'merge').toUpperCase() },
            );
        } else {
            await octokit.graphql(
                `mutation($pullRequestId: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) { pullRequest { number } } }`,
                { pullRequestId: pull.data.node_id },
            );
        }
        const after = await octokit.rest.pulls.get({ owner, repo, pull_number: number });
        return autoMergeState(number, after.data);
    }

    /** Read-only branch protection: required checks and reviews, who may push, and what the rule forbids. */
    async branchProtection(_ctx: unknown, repositoryFullName: string, branch: string): Promise<PlatformBranchProtection> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.request('GET /repos/{owner}/{repo}/branches/{branch}/protection', { owner, repo, branch }).catch((error) => {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
        });
        const notes: string[] = [];
        if (!response) {
            return {
                branch,
                protected: false,
                requiredChecks: { strict: false, contexts: [] },
                requiredReviews: null,
                enforceAdmins: false,
                restrictions: null,
                allowForcePushes: null,
                requiredLinearHistory: null,
                notes: ['No branch protection rule covers this branch.'],
            };
        }
        const rule = response.data as {
            required_status_checks?: { strict?: boolean; contexts?: string[]; checks?: Array<{ context?: string }> } | null;
            required_pull_request_reviews?: {
                required_approving_review_count?: number;
                dismiss_stale_reviews?: boolean;
                require_code_owner_reviews?: boolean;
                require_last_push_approval?: boolean;
            } | null;
            enforce_admins?: { enabled?: boolean } | null;
            restrictions?: { users?: Array<{ login?: string }>; teams?: Array<{ slug?: string }>; apps?: Array<{ slug?: string }> } | null;
            allow_force_pushes?: { enabled?: boolean } | null;
            required_linear_history?: { enabled?: boolean } | null;
        };
        const contexts = rule.required_status_checks?.contexts ?? (rule.required_status_checks?.checks ?? []).map((check) => check.context ?? '').filter(Boolean);
        if (!contexts.length) notes.push('No required status check.');
        return {
            branch,
            protected: true,
            requiredChecks: { strict: Boolean(rule.required_status_checks?.strict), contexts },
            requiredReviews: rule.required_pull_request_reviews
                ? {
                      count: rule.required_pull_request_reviews.required_approving_review_count ?? 0,
                      dismissStale: Boolean(rule.required_pull_request_reviews.dismiss_stale_reviews),
                      requireCodeOwners: Boolean(rule.required_pull_request_reviews.require_code_owner_reviews),
                      requireLastPushApproval: Boolean(rule.required_pull_request_reviews.require_last_push_approval),
                  }
                : null,
            enforceAdmins: Boolean(rule.enforce_admins?.enabled),
            restrictions: rule.restrictions
                ? {
                      users: (rule.restrictions.users ?? []).map((user) => user.login ?? '').filter(Boolean),
                      teams: (rule.restrictions.teams ?? []).map((team) => team.slug ?? '').filter(Boolean),
                      apps: (rule.restrictions.apps ?? []).map((app) => app.slug ?? '').filter(Boolean),
                  }
                : null,
            allowForcePushes: rule.allow_force_pushes?.enabled ?? null,
            requiredLinearHistory: rule.required_linear_history?.enabled ?? null,
            notes,
        };
    }

    async listTriageItems(_ctx: unknown, repositoryFullName: string, limit = 30): Promise<PlatformTriageItem[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.issues.listForRepo({
            owner,
            repo,
            state: 'open',
            sort: 'created',
            direction: 'asc',
            per_page: Math.min(Math.max(1, limit), 100),
        });
        return response.data
            .filter((issue) => !issue.pull_request)
            .map((issue) => ({
                number: issue.number,
                title: issue.title,
                url: issue.html_url,
                author: issue.user?.login ?? null,
                labels: (issue.labels ?? []).map((label) => (typeof label === 'string' ? label : (label.name ?? ''))).filter(Boolean),
                assignees: (issue.assignees ?? []).map((user) => user.login),
                createdAt: issue.created_at,
                updatedAt: issue.updated_at,
            }));
    }

    /** The issue's current revision and author, for deduplicating automatic triage by revision. */
    async issueRevision(_ctx: unknown, repositoryFullName: string, number: number): Promise<{ updatedAt: string; author: string | null; isPullRequest: boolean } | null> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        try {
            const response = await octokit.rest.issues.get({ owner, repo, issue_number: number });
            return { updatedAt: response.data.updated_at, author: response.data.user?.login ?? null, isPullRequest: Boolean(response.data.pull_request) };
        } catch (error) {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
        }
    }

    /**
     * Read-only relationships of one item: its parent and sub-issues (GitHub's sub-issue API), the issues and pull
     * requests its timeline cross-references, and the dependency links it declares. No writes.
     */
    async relationshipGraph(_ctx: unknown, repositoryFullName: string, number: number): Promise<PlatformItemGraph> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const notes: string[] = [];
        const issue = await octokit.rest.issues.get({ owner, repo, issue_number: number });
        const self = issueGraphNode(repositoryFullName, issue.data);
        const nodes = new Map<string, PlatformItemGraphNode>([[self.ref, self]]);
        const edges: PlatformItemGraphEdge[] = [];
        const relate = (from: string, to: string, relation: PlatformItemGraphEdge['relation'], label?: string) => {
            if (from === to) return;
            if (edges.some((edge) => edge.from === from && edge.to === to && edge.relation === relation)) return;
            edges.push({ from, to, relation, ...(label ? { label } : {}) });
        };
        const remember = (node: PlatformItemGraphNode) => {
            nodes.set(node.ref, node);
            return node;
        };

        const parent = await octokit.rest.issues
            .getParent({ owner, repo, issue_number: number })
            .catch((error) => {
                if ((error as { status?: number }).status !== 404) notes.push(`Parent: ${messageOf(error)}`);
                return null;
            });
        if (parent) {
            const node = remember(issueGraphNode(repositoryFullName, parent.data));
            relate(node.ref, self.ref, 'parent');
        }

        const subIssues = await octokit.rest.issues
            .listSubIssues({ owner, repo, issue_number: number, per_page: 50 })
            .catch((error) => {
                notes.push(`Sub-issues: ${messageOf(error)}`);
                return null;
            });
        for (const sub of subIssues?.data ?? []) relate(self.ref, remember(issueGraphNode(repositoryFullName, sub)).ref, 'sub-issue');

        let crossReferenced = 0;
        const timeline = await octokit.rest.issues
            .listEventsForTimeline({ owner, repo, issue_number: number, per_page: 100 })
            .catch((error) => {
                notes.push(`Timeline: ${messageOf(error)}`);
                return null;
            });
        for (const raw of (timeline?.data ?? []) as unknown as Array<Record<string, unknown>>) {
            const event = typeof raw.event === 'string' ? raw.event : '';
            if (event === 'cross-referenced') {
                const source = (raw.source as { issue?: Record<string, unknown> } | undefined)?.issue;
                if (!source || typeof source.number !== 'number') continue;
                const node = remember(issueGraphNode(repositoryFullName, source as unknown as Parameters<typeof issueGraphNode>[1]));
                if (crossReferenced >= 15) {
                    notes.push('Only the first 15 cross-references on the timeline are shown.');
                    break;
                }
                relate(self.ref, node.ref, node.kind === 'pull_request' ? 'linked' : 'cross-reference', node.kind === 'pull_request' ? 'pull request' : 'mention');
                crossReferenced += 1;
            } else if (event === 'blocked-by-added' || event === 'blocking-added') {
                const reference = (raw.blocked_by ?? raw.blocking) as Record<string, unknown> | null | undefined;
                if (!reference || typeof reference.number !== 'number') continue;
                relate(self.ref, remember(issueGraphNode(repositoryFullName, reference as unknown as Parameters<typeof issueGraphNode>[1])).ref, 'linked', event === 'blocked-by-added' ? 'blocked by' : 'blocking');
            }
        }
        return { repository: repositoryFullName, item: self, nodes: [...nodes.values()], edges, notes };
    }

    /** Effective App permission per visible repository, with what each missing grant blocks. Read from the App's own grant. */
    async repositoryPermissions(_ctx: unknown, repositoryFullName?: string | null): Promise<PlatformPermissionMatrix> {
        const status = await this.github.getStatus();
        const repositories = status.repositories.filter((repository) => !repositoryFullName || repository.fullName === repositoryFullName);
        if (repositoryFullName && !repositories.length) throw new Error(`${repositoryFullName} is not accessible to this GitHub App (not installed or not synced)`);
        return repositoryPermissionMatrix({
            permissions: status.app?.permissions ?? null,
            repositories,
            installations: status.installations,
        });
    }

    /** Open issues ranked by text overlap with the given title/body. No embeddings: plain token overlap. */
    async findDuplicateIssues(
        _ctx: unknown,
        repositoryFullName: string,
        input: { title: string; body?: string; number?: number; limit?: number },
    ): Promise<PlatformDuplicateIssue[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        let body = input.body ?? '';
        if (!body && input.number) {
            const issue = await octokit.rest.issues.get({ owner, repo, issue_number: input.number }).catch(() => null);
            body = issue?.data.body ?? '';
        }
        const response = await octokit.rest.issues.listForRepo({ owner, repo, state: 'open', sort: 'updated', direction: 'desc', per_page: 100 });
        const candidates = response.data
            .filter((issue) => !issue.pull_request && issue.number !== input.number)
            .map((issue) => ({
                number: issue.number,
                title: issue.title,
                url: issue.html_url,
                body: issue.body ?? '',
                updatedAt: issue.updated_at,
            }));
        return rankDuplicateIssues(input.title, body, candidates, input.limit ?? 5);
    }

    /** Applies each part of the triage on its own: one refused label never hides the assignee's outcome. */
    async applyIssueTriage(
        _ctx: unknown,
        repositoryFullName: string,
        number: number,
        input: { labels: string[]; assignee?: string | null; priorityLabel?: string | null },
    ): Promise<PlatformTriageResult[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const results: PlatformTriageResult[] = [];
        const attempt = async (action: PlatformTriageResult['action'], target: string, call: () => Promise<unknown>) => {
            try {
                await call();
                results.push({ action, target, ok: true, message: null });
            } catch (error) {
                results.push({ action, target, ok: false, message: messageOf(error) });
            }
        };
        if (input.priorityLabel) {
            const label = input.priorityLabel;
            await attempt('priority', label, () => octokit.rest.issues.addLabels({ owner, repo, issue_number: number, labels: [label] }));
        }
        for (const label of [...new Set(input.labels)]) {
            if (label === input.priorityLabel) continue;
            await attempt('label', label, () => octokit.rest.issues.addLabels({ owner, repo, issue_number: number, labels: [label] }));
        }
        if (input.assignee && input.assignee !== '') {
            const login = input.assignee;
            await attempt('assignee', login, () => octokit.rest.issues.addAssignees({ owner, repo, issue_number: number, assignees: [login] }));
        }
        return results;
    }

    /** Projects (v2) of the repository owner, with every field kind a board UI can edit. `after` pages through boards. */
    async listProjectFields(
        _ctx: unknown,
        repositoryFullName: string,
        options: { after?: string | null } = {},
    ): Promise<{ projects: PlatformProjectBoard[]; notes: string[]; nextCursor: string | null }> {
        const { octokit, repository } = await this.clientFor(repositoryFullName);
        const [owner] = repository.fullName.split('/');
        const installation = (await this.github.listInstallations()).find((entry) => entry.installationId === repository.installationId);
        const ownerKind = installation?.accountType === 'Organization' ? 'organization' : 'user';
        const notes: string[] = [];
        try {
            const data = await octokit.graphql<{
                owner: {
                    projectsV2: {
                        pageInfo: { hasNextPage: boolean; endCursor: string | null };
                        nodes: Array<{
                            id: string;
                            title: string;
                            url: string;
                            fields: {
                                nodes: Array<{
                                    __typename?: string;
                                    id?: string;
                                    name?: string;
                                    dataType?: string;
                                    options?: Array<{ id: string; name: string }>;
                                    configuration?: { iterations?: Array<{ id: string; title: string; startDate: string; duration: number }> } | null;
                                }>;
                            };
                        }>;
                    };
                } | null;
            }>(
                `query($login: String!, $after: String) {
                    owner: ${ownerKind}(login: $login) {
                        projectsV2(first: 20, after: $after) {
                            pageInfo { hasNextPage endCursor }
                            nodes {
                                id title url
                                fields(first: 50) {
                                    nodes {
                                        __typename
                                        ... on ProjectV2Field { id name dataType }
                                        ... on ProjectV2SingleSelectField { id name dataType options { id name } }
                                        ... on ProjectV2IterationField { id name dataType configuration { iterations { id title startDate duration } } }
                                    }
                                }
                            }
                        }
                    }
                }`,
                { login: owner, after: options.after ?? null },
            );
            const projects = (data.owner?.projectsV2.nodes ?? []).map((project) => ({
                id: project.id,
                title: project.title,
                url: project.url,
                owner: owner ?? '',
                fields: (project.fields.nodes ?? [])
                    .filter((field) => Boolean(field.id && field.name))
                    .map((field) => ({
                        id: field.id!,
                        name: field.name!,
                        type: FIELD_TYPE[field.dataType ?? ''] ?? (field.options ? 'single-select' : 'other'),
                        options: field.options ?? [],
                        ...(field.configuration?.iterations?.length ? { iterations: field.configuration.iterations } : {}),
                    })),
            }));
            if (!projects.length) notes.push('No Projects (v2) board visible for this owner; the App needs the Projects permission.');
            const pageInfo = data.owner?.projectsV2.pageInfo;
            return { projects, notes, nextCursor: pageInfo?.hasNextPage ? (pageInfo.endCursor ?? null) : null };
        } catch (error) {
            notes.push(`Projects: ${messageOf(error)}. Reading boards needs the App's Projects permission.`);
            return { projects: [], notes, nextCursor: null };
        }
    }

    /** The board item of one issue or pull request, which every field write needs. */
    private async projectItemId(
        octokit: { graphql: <T>(query: string, variables?: Record<string, unknown>) => Promise<T> },
        owner: string,
        repo: string,
        number: number,
        kind: 'issue' | 'pull_request',
        projectId: string,
    ): Promise<string> {
        const node = kind === 'pull_request' ? 'pullRequest' : 'issue';
        const data = await octokit.graphql<{
            repository: { item: { projectItems: { nodes: Array<{ id: string; project: { id: string } | null }> } } | null } | null;
        }>(
            `query($owner: String!, $name: String!, $number: Int!) {
                repository(owner: $owner, name: $name) {
                    item: ${node}(number: $number) {
                        projectItems(first: 50) { nodes { id project { id } } }
                    }
                }
            }`,
            { owner, name: repo, number },
        );
        const item = (data.repository?.item?.projectItems.nodes ?? []).find((entry) => entry.project?.id === projectId);
        if (!item) throw new Error(`#${number} is not on that project board; add it to the board first`);
        return item.id;
    }

    private async writeProjectField(
        octokit: { graphql: <T>(query: string, variables?: Record<string, unknown>) => Promise<T> },
        input: { projectId: string; itemId: string; fieldId: string; value: PlatformProjectFieldValue },
    ): Promise<void> {
        const value = 'optionId' in input.value
            ? { singleSelectOptionId: input.value.optionId }
            : 'iterationId' in input.value
              ? { iterationId: input.value.iterationId }
              : 'text' in input.value
                ? { text: input.value.text }
                : 'number' in input.value
                  ? { number: input.value.number }
                  : { date: input.value.date };
        await octokit.graphql(
            `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $value: ProjectV2FieldValue!) {
                updateProjectV2ItemFieldValue(
                    input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: $value }
                ) { projectV2Item { id } }
            }`,
            { ...input, value },
        );
    }

    async moveProjectItem(
        _ctx: unknown,
        repositoryFullName: string,
        input: { number: number; kind: 'issue' | 'pull_request'; projectId: string; fieldId: string; optionId: string },
    ): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const itemId = await this.projectItemId(octokit, owner, repo, input.number, input.kind, input.projectId);
        await this.writeProjectField(octokit, { projectId: input.projectId, itemId, fieldId: input.fieldId, value: { optionId: input.optionId } });
    }

    async setProjectItemFieldValue(
        _ctx: unknown,
        repositoryFullName: string,
        input: { number: number; kind: 'issue' | 'pull_request'; projectId: string; fieldId: string; value: PlatformProjectFieldValue },
    ): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const itemId = await this.projectItemId(octokit, owner, repo, input.number, input.kind, input.projectId);
        await this.writeProjectField(octokit, { projectId: input.projectId, itemId, fieldId: input.fieldId, value: input.value });
    }

    /** Each item reports its own outcome: one item missing from the board never hides the others. */
    async bulkSetProjectItemFieldValue(
        _ctx: unknown,
        repositoryFullName: string,
        input: { items: Array<{ number: number; kind: 'issue' | 'pull_request' }>; projectId: string; fieldId: string; value: PlatformProjectFieldValue },
    ): Promise<Array<{ number: number; ok: boolean; message: string | null }>> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const results: Array<{ number: number; ok: boolean; message: string | null }> = [];
        for (const entry of input.items.slice(0, 20)) {
            try {
                const itemId = await this.projectItemId(octokit, owner, repo, entry.number, entry.kind, input.projectId);
                await this.writeProjectField(octokit, { projectId: input.projectId, itemId, fieldId: input.fieldId, value: input.value });
                results.push({ number: entry.number, ok: true, message: null });
            } catch (error) {
                results.push({ number: entry.number, ok: false, message: messageOf(error) });
            }
        }
        return results;
    }

    /**
     * Link an existing issue/PR to a board, or create a draft issue on the board itself. Field defaults are written after
     * the item exists; each refused value is reported in `notes` so the item is never half-created without a word.
     */
    async addProjectItem(
        _ctx: unknown,
        repositoryFullName: string,
        input: {
            projectId: string;
            number?: number | null;
            kind?: 'issue' | 'pull_request';
            title?: string | null;
            body?: string | null;
            fieldDefaults?: Array<{ fieldId: string; value: PlatformProjectFieldValue }>;
        },
    ): Promise<{ itemId: string; url: string | null; draft: boolean; notes: string[] }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const notes: string[] = [];
        let itemId: string | null = null;
        let url: string | null = null;
        let draft = false;
        if (input.number) {
            const node = input.kind === 'pull_request' ? 'pullRequest' : 'issue';
            const existing = await octokit.graphql<{ repository: { item: { id: string; url: string } | null } | null }>(
                `query($owner: String!, $name: String!, $number: Int!) {
                    repository(owner: $owner, name: $name) { item: ${node}(number: $number) { id url } }
                }`,
                { owner, name: repo, number: input.number },
            );
            const content = existing.repository?.item;
            if (!content) throw new Error(`#${input.number} does not exist in ${repositoryFullName}`);
            const added = await octokit.graphql<{ addProjectV2ItemById: { item: { id: string } } | null }>(
                `mutation($projectId: ID!, $contentId: ID!) {
                    addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) { item { id } }
                }`,
                { projectId: input.projectId, contentId: content.id },
            );
            itemId = added.addProjectV2ItemById?.item?.id ?? null;
            url = content.url;
        } else {
            const title = input.title?.trim();
            if (!title) throw new Error('A draft issue needs a title');
            const added = await octokit.graphql<{ addProjectV2DraftIssue: { projectItem: { id: string } } | null }>(
                `mutation($projectId: ID!, $title: String!, $body: String) {
                    addProjectV2DraftIssue(input: { projectId: $projectId, title: $title, body: $body }) { projectItem { id } }
                }`,
                { projectId: input.projectId, title, body: input.body ?? '' },
            );
            itemId = added.addProjectV2DraftIssue?.projectItem?.id ?? null;
            draft = true;
        }
        if (!itemId) throw new Error('GitHub did not return the new board item');
        for (const entry of (input.fieldDefaults ?? []).slice(0, 10)) {
            try {
                await this.writeProjectField(octokit, { projectId: input.projectId, itemId, fieldId: entry.fieldId, value: entry.value });
            } catch (error) {
                notes.push(`Field ${entry.fieldId}: ${messageOf(error)}`);
            }
        }
        return { itemId, url, draft, notes };
    }

    async submitPullRequestReview(
        _ctx: unknown,
        repositoryFullName: string,
        number: number,
        input: { event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body?: string },
    ): Promise<{ state: string | null; url: string | null }> {
        const body = input.body?.trim() ?? '';
        if (input.event !== 'APPROVE' && !body) throw new Error('GitHub needs a comment body for a comment or a change request');
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.pulls.createReview({
            owner,
            repo,
            pull_number: number,
            event: input.event,
            ...(body ? { body } : {}),
        });
        return { state: response.data.state ?? null, url: response.data.html_url ?? null };
    }

    /** CODEOWNERS from one ref, applied to a pull request's changed files (first page) or to explicit paths. */
    async suggestCodeOwners(_ctx: unknown, repositoryFullName: string, input: { number?: number; ref?: string; paths?: string[] }): Promise<PlatformCodeOwners> {
        const { octokit, owner, repo, repository } = await this.clientFor(repositoryFullName);
        let ref = input.ref?.trim() ?? '';
        const notes: string[] = [];
        let files = input.paths ?? [];
        let truncated = false;
        if (input.number) {
            const pull = await octokit.rest.pulls.get({ owner, repo, pull_number: input.number }).catch(() => null);
            if (!ref) ref = pull?.data.base.ref ?? '';
            if (!files.length) {
                const changed = await octokit.rest.pulls.listFiles({ owner, repo, pull_number: input.number, per_page: 100 });
                files = changed.data.map((file) => file.filename);
                truncated = changed.data.length === 100;
                if (truncated) notes.push(`Only the first 100 changed files were read for #${input.number}.`);
            }
        }
        ref = ref || repository.defaultBranch || 'main';
        let text: string | null = null;
        let source: string | null = null;
        for (const path of CODEOWNERS_PATHS) {
            try {
                const response = await octokit.rest.repos.getContent({ owner, repo, path, ref });
                const data = response.data;
                if (!Array.isArray(data) && data.type === 'file' && 'content' in data && typeof data.content === 'string') {
                    text = Buffer.from(data.content, 'base64').toString('utf8');
                    source = path;
                    break;
                }
            } catch (error) {
                if ((error as { status?: number }).status !== 404) notes.push(`${path}: ${messageOf(error)}`);
            }
        }
        if (!text) {
            notes.push(`No CODEOWNERS file at ${ref} (looked at ${CODEOWNERS_PATHS.join(', ')}).`);
            return { ref, source: null, missing: true, files, owners: [], rules: [], truncated, notes };
        }
        const rules = parseCodeowners(text);
        const owners = files.length
            ? codeownersFor(files, rules)
            : [...new Set(rules.flatMap((rule) => rule.owners))];
        const teams = owners.filter((entry) => entry.includes('/'));
        if (teams.length) notes.push(`Teams (${teams.join(', ')}) cannot be requested through the API: ask for them on GitHub.`);
        if (!owners.length && files.length) notes.push('No CODEOWNERS rule matches the changed files.');
        return { ref, source, missing: false, files, owners, rules, truncated, notes };
    }

    async requestPullRequestReviewers(_ctx: unknown, repositoryFullName: string, number: number, logins: string[]): Promise<{ requested: string[]; message: string | null }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const response = await octokit.rest.pulls.requestReviewers({ owner, repo, pull_number: number, reviewers: logins });
        return { requested: (response.data.requested_reviewers ?? []).map((user: { login: string }) => user.login), message: null };
    }

    /** GitHub numbers issues and pull requests together, so `kind` changes nothing on this host. */
    async setItemMilestone(_ctx: unknown, repositoryFullName: string, itemNumber: number, _kind: 'issue' | 'pull_request', milestone: number | null): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.issues.update({ owner, repo, issue_number: itemNumber, milestone });
    }

    async listDiscussions(_ctx: unknown, repositoryFullName: string, limit = MAX): Promise<Array<{ number: number; title: string; url: string; category: string; comments: number; answered: boolean; updatedAt: string }>> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const data = await octokit.graphql<{
            repository: {
                discussions: {
                    nodes: Array<{
                        number: number;
                        title: string;
                        url: string;
                        updatedAt: string;
                        answerChosenAt: string | null;
                        category: { name: string } | null;
                        comments: { totalCount: number };
                    }>;
                };
            } | null;
        }>(
            `query($owner: String!, $name: String!, $first: Int!) {
                repository(owner: $owner, name: $name) {
                    discussions(first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) {
                        nodes { number title url updatedAt answerChosenAt category { name } comments { totalCount } }
                    }
                }
            }`,
            { owner, name: repo, first: Math.min(25, Math.max(1, limit)) },
        );
        return (data.repository?.discussions.nodes ?? []).map((discussion) => ({
            number: discussion.number,
            title: discussion.title,
            url: discussion.url,
            category: discussion.category?.name ?? 'General',
            comments: discussion.comments.totalCount,
            answered: Boolean(discussion.answerChosenAt),
            updatedAt: discussion.updatedAt,
        }));
    }

    async discussionCategories(_ctx: unknown, repositoryFullName: string): Promise<Array<{ id: string; name: string }>> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const data = await octokit.graphql<{ repository: { discussionCategories: { nodes: Array<{ id: string; name: string }> } } | null }>(
            `query($owner: String!, $name: String!) {
                repository(owner: $owner, name: $name) { discussionCategories(first: 25) { nodes { id name } } }
            }`,
            { owner, name: repo },
        );
        return data.repository?.discussionCategories.nodes ?? [];
    }

    async createDiscussion(_ctx: unknown, repositoryFullName: string, input: { categoryId: string; title: string; body: string }): Promise<{ url: string }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const data = await octokit.graphql<{ repository: { id: string } | null }>(
            `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }`,
            { owner, name: repo },
        );
        const repositoryId = data.repository?.id;
        if (!repositoryId) throw new Error(`No repository ${repositoryFullName}`);
        const created = await octokit.graphql<{ createDiscussion: { discussion: { url: string } } }>(
            `mutation($repositoryId: ID!, $categoryId: ID!, $title: String!, $body: String!) {
                createDiscussion(input: { repositoryId: $repositoryId, categoryId: $categoryId, title: $title, body: $body }) { discussion { url } }
            }`,
            { repositoryId, categoryId: input.categoryId, title: input.title, body: input.body },
        );
        return { url: created.createDiscussion.discussion.url };
    }

    async replyToDiscussion(_ctx: unknown, repositoryFullName: string, discussionNumber: number, body: string): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const data = await octokit.graphql<{ repository: { discussion: { id: string } | null } | null }>(
            `query($owner: String!, $name: String!, $number: Int!) {
                repository(owner: $owner, name: $name) { discussion(number: $number) { id } }
            }`,
            { owner, name: repo, number: discussionNumber },
        );
        const discussionId = data.repository?.discussion?.id;
        if (!discussionId) throw new Error(`No discussion #${discussionNumber} in ${repositoryFullName}`);
        await octokit.graphql(
            `mutation($discussionId: ID!, $body: String!) {
                addDiscussionComment(input: { discussionId: $discussionId, body: $body }) { comment { id } }
            }`,
            { discussionId, body },
        );
    }

    /** Unanswered discussions, plus answered ones older than the threshold so an old thread can be revisited. */
    async listDiscussionTriage(
        _ctx: unknown,
        repositoryFullName: string,
        input: { limit?: number; olderThanDays?: number } = {},
    ): Promise<PlatformDiscussionTriage[]> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const olderThanDays = Math.max(1, input.olderThanDays ?? 7);
        const data = await octokit.graphql<{
            repository: {
                discussions: {
                    nodes: Array<{
                        number: number;
                        title: string;
                        url: string;
                        createdAt: string;
                        updatedAt: string;
                        answerChosenAt: string | null;
                        category: { name: string } | null;
                        comments: { totalCount: number };
                    }>;
                };
            } | null;
        }>(
            `query($owner: String!, $name: String!, $first: Int!) {
                repository(owner: $owner, name: $name) {
                    discussions(first: $first, orderBy: { field: UPDATED_AT, direction: ASC }) {
                        nodes {
                            number title url createdAt updatedAt answerChosenAt
                            category { name }
                            comments { totalCount }
                        }
                    }
                }
            }`,
            { owner, name: repo, first: Math.min(50, Math.max(1, input.limit ?? 25)) },
        );
        const now = Date.now();
        return (data.repository?.discussions.nodes ?? [])
            .map((discussion) => {
                const ageDays = Math.max(0, Math.floor((now - new Date(discussion.updatedAt).getTime()) / 86_400_000));
                const answered = Boolean(discussion.answerChosenAt);
                const category = discussion.category?.name ?? 'General';
                return {
                    number: discussion.number,
                    title: discussion.title,
                    url: discussion.url,
                    category,
                    comments: discussion.comments.totalCount,
                    answered,
                    isQuestion: /q&?a|question|help/i.test(category),
                    createdAt: discussion.createdAt,
                    updatedAt: discussion.updatedAt,
                    ageDays,
                };
            })
            .filter((discussion) => !discussion.answered || discussion.ageDays >= olderThanDays);
    }

    /** A plain starting point for a reply; the operator edits it before it is posted, so it never claims facts. */
    async draftDiscussionReply(_ctx: unknown, repositoryFullName: string, discussionNumber: number): Promise<{ draft: string }> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const data = await octokit.graphql<{
            repository: {
                discussion: { title: string; category: { name: string } | null; author: { login: string } | null } | null;
            } | null;
        }>(
            `query($owner: String!, $name: String!, $number: Int!) {
                repository(owner: $owner, name: $name) {
                    discussion(number: $number) { title category { name } author { login } }
                }
            }`,
            { owner, name: repo, number: discussionNumber },
        );
        const discussion = data.repository?.discussion;
        if (!discussion) throw new Error(`No discussion #${discussionNumber} in ${repositoryFullName}`);
        const author = discussion.author?.login ? `Hi @${discussion.author.login} —` : 'Hi —';
        const isQuestion = /q&?a|question|help/i.test(discussion.category?.name ?? '');
        return {
            draft: [
                `${author} thanks for ${isQuestion ? 'the question' : 'opening this'} about “${discussion.title}”.`,
                '',
                isQuestion ? 'We have not answered this yet. To help us get there:' : 'A few details would help us act on this:',
                '- what you expected, and what happened instead',
                '- the version or commit you are on',
                '- any error text or logs',
                '',
                'We will follow up here.',
            ].join('\n'),
        };
    }

    async resolveSecretScanningAlert(_ctx: unknown, repositoryFullName: string, alertNumber: number, resolution: string): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.secretScanning.updateAlert({ owner, repo, alert_number: alertNumber, state: 'resolved', resolution: resolution as 'false_positive' | 'wont_fix' | 'revoked' | 'used_in_tests' });
    }

    async dismissCodeScanningAlert(_ctx: unknown, repositoryFullName: string, alertNumber: number, reason: string): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.codeScanning.updateAlert({ owner, repo, alert_number: alertNumber, state: 'dismissed', dismissed_reason: reason as 'false positive' | "won't fix" | 'used in tests' });
    }

    async dismissDependabotAlert(_ctx: unknown, repositoryFullName: string, alertNumber: number, reason: string): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        await octokit.rest.dependabot.updateAlert({ owner, repo, alert_number: alertNumber, state: 'dismissed', dismissed_reason: reason as 'fix_started' | 'inaccurate' | 'no_bandwidth' | 'not_used' | 'tolerable_risk' });
    }

    /** Re-parse one delivery from GitHub's own App hook log. Diagnostic only: the ledger still deduplicates by id. */
    async replayWebhookDelivery(_ctx: unknown, deliveryId: string): Promise<PlatformWebhookReplay> {
        const delivery = await this.github.webhookDelivery(deliveryId);
        if (!delivery) {
            throw new Error('GitHub no longer keeps this delivery (it keeps 30 days), or it was refused before parsing');
        }
        const bot = await this.botService?.get().catch(() => null);
        const events = parseGithubWebhook({
            event: delivery.event,
            deliveryId,
            payload: delivery.payload,
            botLogins: bot?.bot ? [bot.bot.botLogin, bot.bot.speakerLogin] : [],
        });
        return {
            deliveryId,
            event: delivery.event,
            action: delivery.action,
            deliveredAt: delivery.deliveredAt,
            payloadSummary: summarizePayload(delivery.payload),
            events: events.map(summarizeEvent),
            notes: ['Re-parsed only: deliveries stay deduplicated by id, so no job is started.'],
        };
    }

    async overview(_ctx: unknown, repositoryFullName: string): Promise<PlatformOperationsOverview> {
        const { octokit, owner, repo, repository } = await this.clientFor(repositoryFullName);
        const notes: string[] = [];

        const [actions, deployments, releases] = await Promise.all([
            octokit.rest.actions
                .listWorkflowRunsForRepo({ owner, repo, per_page: MAX })
                .then((response) =>
                    response.data.workflow_runs.map((run) => ({
                        id: run.id,
                        name: run.name ?? run.display_title ?? `Run ${run.id}`,
                        status: run.status ?? 'unknown',
                        conclusion: run.conclusion ?? null,
                        url: run.html_url ?? null,
                        createdAt: run.created_at,
                        attempt: run.run_attempt ?? 1,
                    })),
                )
                .catch((error) => {
                    notes.push(`Actions: ${messageOf(error)}`);
                    return [];
                }),
            octokit.rest.repos
                .listDeployments({ owner, repo, per_page: MAX })
                .then(async (response) => {
                    const rows = await Promise.all(
                        response.data.map(async (deployment) => {
                            // The latest status is the real state; a deployment row alone only says it was created.
                            const status = await octokit.rest.repos
                                .listDeploymentStatuses({ owner, repo, deployment_id: deployment.id, per_page: 1 })
                                .then((statuses) => statuses.data[0] ?? null)
                                .catch(() => null);
                            return {
                                id: deployment.id,
                                environment: deployment.environment,
                                ref: deployment.ref,
                                state: status?.state ?? 'pending',
                                url: status?.environment_url ?? null,
                                createdAt: deployment.created_at,
                            };
                        }),
                    );
                    return rows;
                })
                .catch((error) => {
                    notes.push(`Deployments: ${messageOf(error)}`);
                    return [];
                }),
            octokit.rest.repos
                .listReleases({ owner, repo, per_page: MAX })
                .then((response) => response.data.map((release) => ({
                    tag: release.tag_name,
                    name: release.name ?? release.tag_name,
                    publishedAt: release.published_at ?? null,
                    url: release.html_url,
                })))
                .catch((error) => {
                    notes.push(`Releases: ${messageOf(error)}`);
                    return [];
                }),
        ]);


        let dependabotAlerts: Array<{ number: number; packageName: string; severity: string; summary: string; url: string | null }> = [];
        let dependabot: number | null = null;
        try {
            const alerts = await octokit.paginate(octokit.rest.dependabot.listAlertsForRepo, { owner, repo, per_page: 100, state: 'open' });
            dependabot = alerts.length;
            dependabotAlerts = alerts.slice(0, MAX).map((alert) => ({
                number: alert.number,
                packageName: alert.dependency.package?.name ?? 'unknown',
                severity: alert.security_advisory.severity,
                summary: alert.security_advisory.summary,
                url: alert.html_url ?? null,
            }));
        } catch (error) {
            notes.push(`Dependabot alerts: ${messageOf(error)}`);
        }

        let codeScanningAlerts: Array<{ number: number; rule: string; severity: string; description: string; url: string | null }> = [];
        let codeScanning: number | null = null;
        try {
            const alerts = await octokit.paginate(octokit.rest.codeScanning.listAlertsForRepo, { owner, repo, per_page: 100, state: 'open' });
            codeScanning = alerts.length;
            codeScanningAlerts = alerts.slice(0, MAX).map((alert) => ({
                number: alert.number,
                rule: alert.rule?.id ?? alert.rule?.name ?? 'rule',
                severity: alert.rule?.severity ?? alert.rule?.security_severity_level ?? 'unknown',
                description: alert.rule?.description ?? 'Code scanning alert',
                url: alert.html_url ?? null,
            }));
        } catch (error) {
            notes.push(`Code scanning alerts: ${messageOf(error)}`);
        }

        let secretScanningAlerts: Array<{ number: number; secretType: string; validity: string; url: string | null }> = [];
        let secretScanning: number | null = null;
        try {
            const alerts = await octokit.paginate(octokit.rest.secretScanning.listAlertsForRepo, { owner, repo, per_page: 100, state: 'open' });
            secretScanning = alerts.length;
            secretScanningAlerts = alerts.slice(0, MAX).map((alert) => ({
                number: alert.number ?? 0,
                secretType: alert.secret_type_display_name ?? alert.secret_type ?? 'secret',
                validity: alert.validity ?? 'unknown',
                url: alert.html_url ?? null,
            }));
        } catch (error) {
            notes.push(`Secret scanning alerts: ${messageOf(error)}`);
        }

        const security = {
            dependabot,
            codeScanning,
            secretScanning,
            notes,
            dependabotAlerts,
            codeScanningAlerts,
            secretScanningAlerts,
        };

        return { repository: repository.fullName, actions, deployments, releases, security };
    }
}

// ---------------------------------------------------------------- issue templates

const unquoteTemplateValue = (value: string): string => {
    const trimmed = value.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) return trimmed.slice(1, -1);
    return trimmed;
};

const templateList = (value: string | undefined): string[] => {
    const text = value?.trim() ?? '';
    if (!text) return [];
    const inner = text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text;
    return inner.split(',').map((entry) => unquoteTemplateValue(entry)).filter(Boolean);
};

/** Top-level `key: value` scalars, stopping at the `body:` list. */
function templateScalars(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
        if (/^body\s*:/.test(line)) break;
        const match = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (!match) continue;
        const value = match[2]!.trim();
        if (!value || value === '|' || value === '>') continue;
        out[match[1]!] = unquoteTemplateValue(value);
    }
    return out;
}

/**
 * The `body:` components of an issue form, reduced to what an author has to fill in. Markdown components are dropped;
 * forms below the common shapes (input, textarea, dropdown, checkboxes) keep their id and label but no options.
 */
function templateFormFields(text: string): PlatformIssueTemplateField[] {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((line) => /^body\s*:/.test(line));
    if (start < 0) return [];
    const fields: PlatformIssueTemplateField[] = [];
    let current: PlatformIssueTemplateField | null = null;
    let readingOptions = false;
    const flush = () => {
        if (current?.id && current.label && current.type !== 'markdown') fields.push(current);
        current = null;
    };
    for (const line of lines.slice(start + 1)) {
        if (!line.trim()) continue;
        if (/^\S/.test(line)) break;
        const item = /^\s*-\s*type\s*:\s*(.+)$/.exec(line);
        if (item) {
            flush();
            current = { id: '', label: '', type: unquoteTemplateValue(item[1]!), required: false, description: null, options: [] };
            readingOptions = false;
            continue;
        }
        if (!current) continue;
        const option = /^\s*-\s+(.+)$/.exec(line);
        if (readingOptions && option) {
            current.options.push(unquoteTemplateValue(option[1]!.replace(/^label\s*:\s*/, '')));
            continue;
        }
        const entry = /^\s{2,}([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (!entry) continue;
        const [, key, raw] = entry;
        const value = unquoteTemplateValue(raw!);
        readingOptions = false;
        if (key === 'id') current.id = value;
        else if (key === 'label') current.label = value;
        else if (key === 'description' && !current.description) current.description = value;
        else if (key === 'required') current.required = value === 'true';
        else if (key === 'options') readingOptions = value === '';
    }
    flush();
    return fields;
}

/** One issue template file: markdown front matter, or an issue form. */
export function parseIssueTemplate(fileName: string, text: string): PlatformIssueTemplate | null {
    const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
    if (extension === 'md') {
        const front = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
        if (!front) return null;
        const meta = templateScalars(front[1]!);
        return {
            id: fileName,
            name: meta.name?.trim() || fileName.replace(/\.md$/i, ''),
            description: meta.description?.trim() || null,
            title: meta.title?.trim() || null,
            labels: templateList(meta.labels),
            fields: [],
            body: front[2]!.trim(),
        };
    }
    if (extension !== 'yml' && extension !== 'yaml') return null;
    const meta = templateScalars(text);
    return {
        id: fileName,
        name: meta.name?.trim() || fileName.replace(/\.ya?ml$/i, ''),
        description: meta.description?.trim() || null,
        title: meta.title?.trim() || null,
        labels: templateList(meta.labels),
        fields: templateFormFields(text),
        body: '',
    };
}

/** The issue body: the template's own text, then one section per filled field in the form's order. */
export function renderIssueTemplateBody(template: PlatformIssueTemplate, fields: Record<string, string>): string {
    const parts: string[] = [];
    if (template.body.trim()) parts.push(template.body.trim());
    const known = new Set<string>();
    for (const field of template.fields) {
        known.add(field.id);
        const value = (fields[field.id] ?? '').trim();
        if (!value) {
            if (field.required) throw new Error(`"${field.label}" is required by the template`);
            continue;
        }
        parts.push(`### ${field.label}\n\n${value}`);
    }
    for (const [key, value] of Object.entries(fields)) {
        if (known.has(key) || !value.trim()) continue;
        parts.push(`### ${key}\n\n${value.trim()}`);
    }
    return parts.join('\n\n');
}

const autoMergeState = (
    number: number,
    pull: { auto_merge?: { merge_method?: string | null; enabled_by?: { login?: string } | null } | null; mergeable?: boolean | null },
): PlatformAutoMergeState => {
    const notes: string[] = [];
    if (pull.mergeable === null || pull.mergeable === undefined) notes.push('GitHub is still computing whether this pull request can merge; try again shortly.');
    return {
        number,
        enabled: Boolean(pull.auto_merge),
        method: pull.auto_merge?.merge_method ?? null,
        enabledBy: pull.auto_merge?.enabled_by?.login ?? null,
        mergeable: pull.mergeable ?? null,
        notes,
    };
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const releaseOf = (release: {
    tag_name: string;
    name: string | null;
    draft: boolean;
    prerelease: boolean;
    published_at?: string | null;
    html_url: string;
}): PlatformRelease => ({
    tag: release.tag_name,
    name: release.name ?? release.tag_name,
    draft: release.draft,
    prerelease: release.prerelease,
    publishedAt: release.published_at ?? null,
    url: release.html_url,
});

/** One issue/pull request as a graph node. Works for REST issues and timeline references alike. */
function issueGraphNode(
    repository: string,
    issue: { number: number; title: string; html_url?: string | null; url?: string | null; state?: string | null; pull_request?: unknown },
): PlatformItemGraphNode {
    return {
        ref: `${repository}#${issue.number}`,
        number: issue.number,
        title: issue.title,
        url: issue.html_url ?? issue.url ?? '',
        kind: issue.pull_request ? 'pull_request' : 'issue',
        state: issue.state ?? null,
    };
}

/** What each permission key must grant for the features this platform offers, and what it blocks when missing. */
const REQUIRED_CODE_PERMISSIONS = [
    { key: 'contents', level: 'write', effect: 'clone, push a branch and publish a release' },
    { key: 'issues', level: 'write', effect: 'comment, label, assign and close issues' },
    { key: 'pull_requests', level: 'write', effect: 'open, review and merge pull requests' },
    { key: 'actions', level: 'write', effect: 'read job logs and re-run or cancel workflow runs' },
    { key: 'projects', level: 'read', effect: 'read and edit Projects (v2) boards' },
] as const;

const PERMISSION_RANK: Record<string, number> = { read: 1, write: 2, admin: 3 };

/**
 * Effective App permissions per repository. GitHub grants App permissions account-wide, so every visible repository
 * gets the same level; the row is what lets the dashboard say "this repository, this grant". Pure, so it is tested.
 */
export function repositoryPermissionMatrix(input: {
    permissions: Record<string, string> | null;
    repositories: Array<{ fullName: string; private?: boolean; installationId: number }>;
    installations?: Array<{ installationId: number; suspended?: boolean }>;
}): PlatformPermissionMatrix {
    const notes: string[] = [];
    if (!input.permissions) notes.push('GitHub did not report the App permissions yet; refresh the platform health card.');
    const levelFor = (key: string): string | null => {
        const names = key === 'projects' ? ['organization_projects', 'projects'] : [key];
        for (const name of names) {
            const value = input.permissions?.[name];
            if (value) return value;
        }
        return null;
    };
    const repositories: PlatformRepositoryPermissions[] = input.repositories.map((repository) => {
        const permissions = {
            contents: levelFor('contents'),
            issues: levelFor('issues'),
            pull_requests: levelFor('pull_requests'),
            actions: levelFor('actions'),
            projects: levelFor('projects'),
        };
        const missing = REQUIRED_CODE_PERMISSIONS.filter((required) => (PERMISSION_RANK[permissions[required.key] ?? ''] ?? 0) < PERMISSION_RANK[required.level]!).map(
            (required) => ({ permission: `${required.key}: ${required.level}`, effect: required.effect }),
        );
        const repoNotes: string[] = [];
        if (input.installations?.find((installation) => installation.installationId === repository.installationId)?.suspended) {
            repoNotes.push('The App installation is suspended: nothing can be read or written on this repository until its owner reinstalls it.');
        }
        return { repository: repository.fullName, installationId: repository.installationId, private: repository.private ?? false, permissions, missing, notes: repoNotes };
    });
    return { repositories, notes };
}

// ---------------------------------------------------------------- duplicate issues

const STOP_WORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'not', 'are', 'was', 'were', 'but', 'you', 'your',
    'when', 'what', 'why', 'how', 'can', 'cannot', 'does', 'did', 'use', 'using', 'into', 'out', 'all', 'any', 'its',
    'our', 'their', 'they', 'them', 'there', 'then', 'than', 'would', 'could', 'should', 'about', 'after', 'before',
    'issue', 'bug', 'error', 'problem', 'please', 'thanks',
]);

/** Meaningful lowercase words of a title/body, dropping markdown fences and stop words. */
export function tokensOf(text: string): Set<string> {
    return new Set(
        text
            .toLowerCase()
            .replace(/```[\s\S]*?```/g, ' ')
            .split(/[^a-z0-9_+#.-]+/)
            .filter((token) => token.length > 2 && !STOP_WORDS.has(token)),
    );
}

function jaccard(a: Set<string>, b: Set<string>): number {
    if (!a.size || !b.size) return 0;
    let shared = 0;
    for (const token of a) if (b.has(token)) shared++;
    return shared / (a.size + b.size - shared);
}

/**
 * Rank open issues by token overlap with the text. Title overlap weighs more than body overlap; a candidate that
 * contains every title word gets a boost. Pure, so the scoring is unit tested without GitHub.
 */
export function rankDuplicateIssues(
    title: string,
    body: string,
    candidates: Array<{ number: number; title: string; url: string; body?: string; updatedAt: string }>,
    limit = 5,
): PlatformDuplicateIssue[] {
    const sourceTitle = tokensOf(title);
    const sourceAll = tokensOf(`${title}\n${body}`);
    const scored = candidates
        .map((candidate) => {
            const candidateTitle = tokensOf(candidate.title);
            const candidateAll = tokensOf(`${candidate.title}\n${candidate.body ?? ''}`);
            let score = body ? 0.4 * jaccard(sourceTitle, candidateTitle) + 0.6 * jaccard(sourceAll, candidateAll) : jaccard(sourceTitle, candidateTitle);
            if (sourceTitle.size && [...sourceTitle].every((token) => candidateTitle.has(token))) score = Math.min(1, score + 0.2);
            const sharedTerms = [...sourceAll]
                .filter((token) => candidateAll.has(token))
                .sort((a, b) => b.length - a.length || a.localeCompare(b))
                .slice(0, 6);
            const confidence: PlatformDuplicateIssue['confidence'] = score >= 0.5 ? 'high' : score >= 0.3 ? 'medium' : 'low';
            return { number: candidate.number, title: candidate.title, url: candidate.url, score: Math.round(score * 100) / 100, confidence, sharedTerms, updatedAt: candidate.updatedAt };
        })
        .filter((candidate) => candidate.score >= 0.15)
        .sort((a, b) => b.score - a.score || a.number - b.number);
    return scored.slice(0, limit);
}

// ---------------------------------------------------------------- CODEOWNERS

/** Parse a CODEOWNERS file: comments and blank lines dropped, owners are the `@` entries. */
export function parseCodeowners(text: string): Array<{ pattern: string; owners: string[] }> {
    return text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => {
            const [pattern, ...owners] = line.split(/\s+/);
            return { pattern: pattern ?? '', owners: owners.filter((owner) => owner.startsWith('@')) };
        })
        .filter((rule) => rule.pattern && rule.owners.length);
}

function codeownersRegex(pattern: string): RegExp {
    const rooted = pattern.startsWith('/');
    let rest = rooted ? pattern.replace(/^\/+/, '') : pattern;
    const directory = rest.endsWith('/');
    rest = rest.replace(/\/+$/, '');
    const hasSlash = rooted || rest.includes('/');
    let out = '';
    for (let index = 0; index < rest.length; index++) {
        const char = rest[index]!;
        if (char === '*') {
            if (rest[index + 1] === '*') {
                out += '.*';
                index++;
                if (rest[index + 1] === '/') index++;
            } else {
                out += '[^/]*';
            }
        } else if (char === '?') {
            out += '[^/]';
        } else {
            out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    return new RegExp(`^${hasSlash ? '' : '(?:.*/)?'}${out}${directory ? '(?:/.*)?' : ''}$`);
}

/** Owners of the matching files. Code owners follow GitHub's rule: the last matching pattern wins. */
export function codeownersFor(files: string[], rules: Array<{ pattern: string; owners: string[] }>): string[] {
    const compiled = rules.map((rule) => ({ regex: codeownersRegex(rule.pattern), owners: rule.owners }));
    const owners: string[] = [];
    for (const file of files) {
        let matched: string[] | null = null;
        for (const rule of compiled) if (rule.regex.test(file)) matched = rule.owners;
        for (const owner of matched ?? []) if (!owners.includes(owner)) owners.push(owner);
    }
    return owners;
}

// ---------------------------------------------------------------- webhook replay summary

function summarizePayload(payload: Record<string, unknown>): string {
    const data = payload as {
        repository?: { full_name?: string };
        sender?: { login?: string };
        issue?: { title?: string };
        pull_request?: { title?: string };
        discussion?: { title?: string };
        workflow_run?: { name?: string; head_branch?: string };
        check_suite?: { head_branch?: string };
    };
    const target = data.issue?.title ?? data.pull_request?.title ?? data.discussion?.title ?? data.workflow_run?.name ?? data.check_suite?.head_branch;
    const parts = [data.repository?.full_name, target, data.sender?.login ? `by ${data.sender.login}` : null].filter((part): part is string => Boolean(part));
    return parts.length ? parts.join(' · ') : 'No human-readable summary in the payload';
}

function summarizeEvent(event: HostEvent): { type: string; summary: string } {
    switch (event.type) {
        case 'work':
            return { type: 'work', summary: `${event.trigger.event}${event.trigger.action ? `.${event.trigger.action}` : ''} on ${event.work.scope}#${event.work.number}` };
        case 'ci_completed':
            return { type: 'ci_completed', summary: `${event.repository} ${event.branch}: ${event.conclusion}` };
        case 'directory-changed':
            return { type: 'directory-changed', summary: event.reason };
        default:
            return { type: 'ignored', summary: event.reason };
    }
}
