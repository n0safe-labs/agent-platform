import { Injectable } from '@nestjs/common';
import type {
    PlatformAssignableUser,
    PlatformCheckRun,
    PlatformMilestone,
    PlatformOperations,
    PlatformOperationsOverview,
    PlatformProjectBoard,
    PlatformPullRequestReview,
    PlatformTriageItem,
    PlatformTriageResult,
    PlatformWorkflowJob,
} from '@agent-platform/plugin-sdk';
import { GitHubAppService } from './github-app.service';
import { GithubRepositoriesRepository } from './github-apps.repository';

const MAX = 8;

/** Read-only operational surfaces of one repository. Every optional surface fails independently and is reported. */
@Injectable()
export class GithubOperationsService implements PlatformOperations {
    constructor(
        private readonly github: GitHubAppService,
        private readonly repositories: GithubRepositoriesRepository,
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
            name: run.name,
            state: run.status,
            conclusion: run.conclusion ?? null,
            url: run.html_url ?? run.details_url ?? null,
            summary: run.output?.title ?? run.output?.summary ?? null,
        }));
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

    /** Projects (v2) of the repository owner, reduced to the single-select fields a board UI can move items between. */
    async listProjectFields(_ctx: unknown, repositoryFullName: string): Promise<{ projects: PlatformProjectBoard[]; notes: string[] }> {
        const { octokit, repository } = await this.clientFor(repositoryFullName);
        const [owner] = repository.fullName.split('/');
        const installation = (await this.github.listInstallations()).find((entry) => entry.installationId === repository.installationId);
        const ownerKind = installation?.accountType === 'Organization' ? 'organization' : 'user';
        const notes: string[] = [];
        try {
            const data = await octokit.graphql<{
                owner: {
                    projectsV2: {
                        nodes: Array<{
                            id: string;
                            title: string;
                            url: string;
                            fields: { nodes: Array<{ __typename?: string; id?: string; name?: string; options?: Array<{ id: string; name: string }> }> };
                        }>;
                    };
                } | null;
            }>(
                `query($login: String!) {
                    owner: ${ownerKind}(login: $login) {
                        projectsV2(first: 20) {
                            nodes {
                                id title url
                                fields(first: 20) {
                                    nodes {
                                        __typename
                                        ... on ProjectV2SingleSelectField { id name options { id name } }
                                    }
                                }
                            }
                        }
                    }
                }`,
                { login: owner },
            );
            const projects = (data.owner?.projectsV2.nodes ?? []).map((project) => ({
                id: project.id,
                title: project.title,
                url: project.url,
                owner: owner ?? '',
                fields: (project.fields.nodes ?? [])
                    .filter((field): field is { id: string; name: string; options: Array<{ id: string; name: string }> } => Boolean(field.id && field.name && field.options))
                    .map((field) => ({ id: field.id, name: field.name, options: field.options })),
            }));
            if (!projects.length) notes.push('No Projects (v2) board visible for this owner; the App needs the Projects permission.');
            return { projects, notes };
        } catch (error) {
            notes.push(`Projects: ${messageOf(error)}. Reading boards needs the App's Projects permission.`);
            return { projects: [], notes };
        }
    }

    async moveProjectItem(
        _ctx: unknown,
        repositoryFullName: string,
        input: { number: number; kind: 'issue' | 'pull_request'; projectId: string; fieldId: string; optionId: string },
    ): Promise<void> {
        const { octokit, owner, repo } = await this.clientFor(repositoryFullName);
        const node = input.kind === 'pull_request' ? 'pullRequest' : 'issue';
        const data = await octokit.graphql<{
            repository: {
                item: { projectItems: { nodes: Array<{ id: string; project: { id: string } | null }> } } | null;
            } | null;
        }>(
            `query($owner: String!, $name: String!, $number: Int!) {
                repository(owner: $owner, name: $name) {
                    item: ${node}(number: $number) {
                        projectItems(first: 50) { nodes { id project { id } } }
                    }
                }
            }`,
            { owner, name: repo, number: input.number },
        );
        const item = (data.repository?.item?.projectItems.nodes ?? []).find((entry) => entry.project?.id === input.projectId);
        if (!item) throw new Error(`#${input.number} is not on that project board; add it to the board first`);
        await octokit.graphql(
            `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
                updateProjectV2ItemFieldValue(
                    input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: { singleSelectOptionId: $optionId } }
                ) { projectV2Item { id } }
            }`,
            { projectId: input.projectId, itemId: item.id, fieldId: input.fieldId, optionId: input.optionId },
        );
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

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
