import { describe, expect, it, vi } from 'vitest';
import { codeownersFor, GithubOperationsService, parseCodeowners, parseIssueTemplate, rankDuplicateIssues, renderIssueTemplateBody, repositoryPermissionMatrix, tokensOf } from './github-operations.service';

function setup(jobs: unknown[]) {
    const listJobsForWorkflowRun = vi.fn().mockResolvedValue({ data: { jobs } });
    const github = { installationClient: vi.fn().mockResolvedValue({ rest: { actions: { listJobsForWorkflowRun } } }) };
    const repositories = { findByFullName: vi.fn().mockResolvedValue({ fullName: 'acme/app', installationId: 7 }) };
    return { service: new GithubOperationsService(github as never, repositories as never), listJobsForWorkflowRun };
}

function setupRest(rest: Record<string, unknown>) {
    const github = { installationClient: vi.fn().mockResolvedValue({ rest }) };
    const repositories = { findByFullName: vi.fn().mockResolvedValue({ fullName: 'acme/app', installationId: 7 }) };
    return new GithubOperationsService(github as never, repositories as never);
}

describe('GithubOperationsService.runJobs', () => {
    it('lists the first page of jobs with each step, and stays null-safe on missing fields', async () => {
        const { service, listJobsForWorkflowRun } = setup([
            {
                id: 11,
                name: 'build',
                status: 'completed',
                conclusion: 'failure',
                started_at: '2026-01-01T00:00:00Z',
                completed_at: '2026-01-01T00:01:00Z',
                html_url: 'https://github.com/acme/app/actions/runs/5/job/11',
                steps: [
                    { number: 1, name: 'checkout', status: 'completed', conclusion: 'success' },
                    { number: 2, name: 'test', status: 'completed', conclusion: 'failure' },
                ],
            },
            { id: 12, name: 'lint', status: 'in_progress', conclusion: null, steps: null },
        ]);

        const jobs = await service.runJobs(undefined, 'acme/app', 5);

        expect(listJobsForWorkflowRun).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', run_id: 5, per_page: 50 });
        expect(jobs).toEqual([
            {
                id: 11,
                name: 'build',
                status: 'completed',
                conclusion: 'failure',
                startedAt: '2026-01-01T00:00:00Z',
                completedAt: '2026-01-01T00:01:00Z',
                url: 'https://github.com/acme/app/actions/runs/5/job/11',
                steps: [
                    { number: 1, name: 'checkout', status: 'completed', conclusion: 'success' },
                    { number: 2, name: 'test', status: 'completed', conclusion: 'failure' },
                ],
            },
            { id: 12, name: 'lint', status: 'in_progress', conclusion: null, startedAt: null, completedAt: null, url: null, steps: [] },
        ]);
    });
});

describe('GithubOperationsService.listCheckRuns', () => {
    it('maps each check run to state, conclusion, name and url, null-safe on missing output', async () => {
        const listForRef = vi.fn().mockResolvedValue({
            data: {
                check_runs: [
                    { id: 31, name: 'ci', status: 'completed', conclusion: 'success', html_url: 'https://github.com/acme/app/runs/1', details_url: 'https://ci', output: { title: 'All green', summary: 'ok' } },
                    { id: 32, name: 'lint', status: 'in_progress', conclusion: null, html_url: null, details_url: 'https://ci/2', output: null },
                ],
            },
        });
        const service = setupRest({ checks: { listForRef } });

        const checks = await service.listCheckRuns(undefined, 'acme/app', 'refs/pull/5/head');

        expect(listForRef).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', ref: 'refs/pull/5/head', per_page: 100 });
        expect(checks).toEqual([
            { id: 31, name: 'ci', state: 'completed', conclusion: 'success', url: 'https://github.com/acme/app/runs/1', summary: 'All green' },
            { id: 32, name: 'lint', state: 'in_progress', conclusion: null, url: 'https://ci/2', summary: null },
        ]);
    });
});

describe('GithubOperationsService.listPullRequestReviews', () => {
    it('reads reviews of the most recently updated pull requests and previews the body', async () => {
        const list = vi.fn().mockResolvedValue({ data: [{ number: 12, title: 'Fix login', html_url: 'https://github.com/acme/app/pull/12' }] });
        const listReviews = vi.fn().mockResolvedValue({
            data: [
                { state: 'APPROVED', submitted_at: '2026-01-02T00:00:00Z', body: 'Looks good', html_url: 'https://github.com/acme/app/pull/12#pullrequestreview-1', user: { login: 'ana' } },
                { state: 'CHANGES_REQUESTED', submitted_at: null, body: null, html_url: null, user: null },
            ],
        });
        const service = setupRest({ pulls: { list, listReviews } });

        const reviews = await service.listPullRequestReviews(undefined, 'acme/app', 3);

        expect(list).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', state: 'all', sort: 'updated', direction: 'desc', per_page: 3 });
        expect(listReviews).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', pull_number: 12, per_page: 10 });
        expect(reviews).toEqual([
            { number: 12, title: 'Fix login', author: 'ana', state: 'APPROVED', submittedAt: '2026-01-02T00:00:00Z', body: 'Looks good', url: 'https://github.com/acme/app/pull/12#pullrequestreview-1' },
            { number: 12, title: 'Fix login', author: 'ghost', state: 'CHANGES_REQUESTED', submittedAt: null, body: '', url: 'https://github.com/acme/app/pull/12' },
        ]);
    });
});

describe('GithubOperationsService.mergePullRequest', () => {
    it('passes the chosen method and the optional title and message', async () => {
        const merge = vi.fn().mockResolvedValue({ data: { merged: true } });
        const service = setupRest({ pulls: { merge } });

        await service.mergePullRequest(undefined, 'acme/app', 12, { method: 'squash', title: 'Fix login', message: 'One commit' });

        expect(merge).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', pull_number: 12, merge_method: 'squash', commit_title: 'Fix login', commit_message: 'One commit' });
    });

    it('omits the commit title and message when they are empty', async () => {
        const merge = vi.fn().mockResolvedValue({ data: { merged: true } });
        const service = setupRest({ pulls: { merge } });

        await service.mergePullRequest(undefined, 'acme/app', 12, { method: 'rebase' });

        expect(merge).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', pull_number: 12, merge_method: 'rebase' });
    });

    it('reports conflicts instead of the generic refusal', async () => {
        const merge = vi.fn().mockRejectedValue(Object.assign(new Error('Pull Request is not mergeable'), { status: 405 }));
        const get = vi.fn().mockResolvedValue({ data: { mergeable: false, mergeable_state: 'dirty', base: { ref: 'main' }, head: { sha: 'abc' } } });
        const service = setupRest({ pulls: { merge, get } });

        await expect(service.mergePullRequest(undefined, 'acme/app', 12, { method: 'merge' })).rejects.toThrow(/#12: it conflicts with main/);
    });

    it('names the failing checks when a blocked pull request is refused', async () => {
        const merge = vi.fn().mockRejectedValue(Object.assign(new Error('Pull Request is not mergeable'), { status: 405 }));
        const get = vi.fn().mockResolvedValue({ data: { mergeable: true, mergeable_state: 'blocked', base: { ref: 'main' }, head: { sha: 'abc' } } });
        const listForRef = vi.fn().mockResolvedValue({
            data: { check_runs: [{ name: 'ci', status: 'completed', conclusion: 'failure' }, { name: 'lint', status: 'completed', conclusion: 'success' }] },
        });
        const service = setupRest({ pulls: { merge, get }, checks: { listForRef } });

        await expect(service.mergePullRequest(undefined, 'acme/app', 12, { method: 'merge' })).rejects.toThrow(/checks failing \(ci\)/);
        expect(listForRef).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', ref: 'abc', per_page: 100 });
    });

    it('lets any other error through untouched', async () => {
        const merge = vi.fn().mockRejectedValue(Object.assign(new Error('Bad credentials'), { status: 401 }));
        const service = setupRest({ pulls: { merge } });

        await expect(service.mergePullRequest(undefined, 'acme/app', 12, { method: 'merge' })).rejects.toThrow('Bad credentials');
    });
});

describe('GithubOperationsService.setItemState', () => {
    it('closes a pull request through the pulls endpoint', async () => {
        const update = vi.fn().mockResolvedValue({ data: {} });
        const service = setupRest({ pulls: { update } });

        await service.setItemState(undefined, 'acme/app', 12, 'pull_request', 'closed');

        expect(update).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', pull_number: 12, state: 'closed' });
    });

    it('reopens an issue through the issues endpoint', async () => {
        const update = vi.fn().mockResolvedValue({ data: {} });
        const service = setupRest({ issues: { update } });

        await service.setItemState(undefined, 'acme/app', 7, 'issue', 'open');

        expect(update).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', issue_number: 7, state: 'open' });
    });
});

describe('GithubOperationsService.assignees', () => {
    it('lists the first page of assignable people', async () => {
        const listAssignees = vi.fn().mockResolvedValue({ data: [{ login: 'ana', avatar_url: 'https://avatars/ana' }, { login: 'bo', avatar_url: null }] });
        const service = setupRest({ issues: { listAssignees } });

        const users = await service.listAssignableUsers(undefined, 'acme/app');

        expect(listAssignees).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', per_page: 100 });
        expect(users).toEqual([{ login: 'ana', avatarUrl: 'https://avatars/ana' }, { login: 'bo', avatarUrl: null }]);
    });

    it('adds and removes one person by login', async () => {
        const addAssignees = vi.fn().mockResolvedValue({ data: {} });
        const removeAssignees = vi.fn().mockResolvedValue({ data: {} });
        const service = setupRest({ issues: { addAssignees, removeAssignees } });

        await service.setItemAssignee(undefined, 'acme/app', 7, 'ana', 'add');
        await service.setItemAssignee(undefined, 'acme/app', 7, 'ana', 'remove');

        expect(addAssignees).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', issue_number: 7, assignees: ['ana'] });
        expect(removeAssignees).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', issue_number: 7, assignees: ['ana'] });
    });
});

describe('GithubOperationsService.milestones', () => {    it('lists open and closed milestones, null-safe on the due date', async () => {
        const listMilestones = vi.fn().mockResolvedValue({
            data: [{ number: 3, title: 'v2.0', state: 'open', due_on: '2026-06-01T00:00:00Z' }, { number: 2, title: 'v1.0', state: 'closed', due_on: null }],
        });
        const service = setupRest({ issues: { listMilestones } });

        const milestones = await service.listMilestones(undefined, 'acme/app');

        expect(listMilestones).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', state: 'all', sort: 'due_on', direction: 'asc', per_page: 100 });
        expect(milestones).toEqual([
            { number: 3, title: 'v2.0', state: 'open', dueOn: '2026-06-01T00:00:00Z' },
            { number: 2, title: 'v1.0', state: 'closed', dueOn: null },
        ]);
    });

    it('sets and clears the milestone of an item through the issues endpoint', async () => {
        const update = vi.fn().mockResolvedValue({ data: {} });
        const service = setupRest({ issues: { update } });

        await service.setItemMilestone(undefined, 'acme/app', 7, 'issue', 3);
        await service.setItemMilestone(undefined, 'acme/app', 7, 'issue', null);

        expect(update).toHaveBeenNthCalledWith(1, { owner: 'acme', repo: 'app', issue_number: 7, milestone: 3 });
        expect(update).toHaveBeenNthCalledWith(2, { owner: 'acme', repo: 'app', issue_number: 7, milestone: null });
    });
});

describe('GithubOperationsService.createIssue', () => {
    it('creates an issue with its labels, assignee and milestone', async () => {
        const create = vi.fn().mockResolvedValue({ data: { number: 42, html_url: 'https://github.com/acme/app/issues/42' } });
        const service = setupRest({ issues: { create } });

        const created = await service.createIssue(undefined, 'acme/app', { title: 'Bug', body: 'It breaks', labels: ['bug', 'backend'], assignee: 'ana', milestone: 3 });

        expect(create).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', title: 'Bug', body: 'It breaks', labels: ['bug', 'backend'], assignees: ['ana'], milestone: 3 });
        expect(created).toEqual({ number: 42, url: 'https://github.com/acme/app/issues/42' });
    });

    it('omits empty labels, assignee and milestone', async () => {
        const create = vi.fn().mockResolvedValue({ data: { number: 42, html_url: 'https://github.com/acme/app/issues/42' } });
        const service = setupRest({ issues: { create } });

        await service.createIssue(undefined, 'acme/app', { title: 'Bug', body: '', labels: [], milestone: null });

        expect(create).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', title: 'Bug', body: '' });
    });
});

describe('GithubOperationsService.listTriageItems', () => {
    it('lists open issues only, oldest first, with labels, assignees and age', async () => {
        const listForRepo = vi.fn().mockResolvedValue({
            data: [
                {
                    number: 7,
                    title: 'Crash on save',
                    html_url: 'https://github.com/acme/app/issues/7',
                    user: { login: 'ana' },
                    labels: [{ name: 'bug' }, 'backend'],
                    assignees: [{ login: 'bo' }],
                    created_at: '2026-01-01T00:00:00Z',
                    updated_at: '2026-01-02T00:00:00Z',
                },
                { number: 8, title: 'A pull request', pull_request: {}, created_at: '2026-01-03T00:00:00Z', updated_at: '2026-01-03T00:00:00Z' },
            ],
        });
        const service = setupRest({ issues: { listForRepo } });

        const items = await service.listTriageItems(undefined, 'acme/app', 10);

        expect(listForRepo).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', state: 'open', sort: 'created', direction: 'asc', per_page: 10 });
        expect(items).toEqual([
            {
                number: 7,
                title: 'Crash on save',
                url: 'https://github.com/acme/app/issues/7',
                author: 'ana',
                labels: ['bug', 'backend'],
                assignees: ['bo'],
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-02T00:00:00Z',
            },
        ]);
    });
});

describe('GithubOperationsService.applyIssueTriage', () => {
    it('applies the priority, the labels and the assignee, each on its own', async () => {
        const addLabels = vi.fn().mockResolvedValue({ data: [] });
        const addAssignees = vi.fn().mockResolvedValue({ data: {} });
        const service = setupRest({ issues: { addLabels, addAssignees } });

        const results = await service.applyIssueTriage(undefined, 'acme/app', 7, { labels: ['bug', 'bug', 'backend'], assignee: 'ana', priorityLabel: 'priority: p1' });

        expect(addLabels).toHaveBeenNthCalledWith(1, { owner: 'acme', repo: 'app', issue_number: 7, labels: ['priority: p1'] });
        expect(addLabels).toHaveBeenNthCalledWith(2, { owner: 'acme', repo: 'app', issue_number: 7, labels: ['bug'] });
        expect(addLabels).toHaveBeenNthCalledWith(3, { owner: 'acme', repo: 'app', issue_number: 7, labels: ['backend'] });
        expect(addAssignees).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', issue_number: 7, assignees: ['ana'] });
        expect(results).toEqual([
            { action: 'priority', target: 'priority: p1', ok: true, message: null },
            { action: 'label', target: 'bug', ok: true, message: null },
            { action: 'label', target: 'backend', ok: true, message: null },
            { action: 'assignee', target: 'ana', ok: true, message: null },
        ]);
    });

    it('reports one refused action and keeps applying the next ones', async () => {
        const addLabels = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Label does not exist'), { status: 422 })).mockResolvedValue({ data: [] });
        const addAssignees = vi.fn().mockResolvedValue({ data: {} });
        const service = setupRest({ issues: { addLabels, addAssignees } });

        const results = await service.applyIssueTriage(undefined, 'acme/app', 7, { labels: ['unknown', 'bug'], assignee: 'ana' });

        expect(results).toEqual([
            { action: 'label', target: 'unknown', ok: false, message: 'Label does not exist' },
            { action: 'label', target: 'bug', ok: true, message: null },
            { action: 'assignee', target: 'ana', ok: true, message: null },
        ]);
        expect(addAssignees).toHaveBeenCalled();
    });
});

function setupGraphql(graphql: ReturnType<typeof vi.fn>, installations: Array<{ installationId: number; accountType: string }> = [{ installationId: 7, accountType: 'Organization' }]) {
    const github = { installationClient: vi.fn().mockResolvedValue({ rest: {}, graphql }), listInstallations: vi.fn().mockResolvedValue(installations) };
    const repositories = { findByFullName: vi.fn().mockResolvedValue({ fullName: 'acme/app', installationId: 7 }) };
    return new GithubOperationsService(github as never, repositories as never);
}

describe('GithubOperationsService.listProjectFields', () => {
    it('reads the owner board with its single-select fields and options', async () => {
        const graphql = vi.fn().mockResolvedValue({
            owner: {
                projectsV2: {
                    pageInfo: { hasNextPage: true, endCursor: 'CURSOR_1' },
                    nodes: [
                        {
                            id: 'P_1',
                            title: 'Roadmap',
                            url: 'https://github.com/orgs/acme/projects/1',
                            fields: {
                                nodes: [
                                    { __typename: 'ProjectV2SingleSelectField', id: 'F_status', name: 'Status', dataType: 'SINGLE_SELECT', options: [{ id: 'O_todo', name: 'Todo' }, { id: 'O_done', name: 'Done' }] },
                                    { __typename: 'ProjectV2Field', id: undefined, name: 'Notes' },
                                ],
                            },
                        },
                    ],
                },
            },
        });
        const service = setupGraphql(graphql);

        const result = await service.listProjectFields(undefined, 'acme/app');

        const [query, variables] = graphql.mock.calls[0]!;
        expect(query).toContain('projectsV2(first: 20, after: $after)');
        expect(query).toContain('organization(login: $login)');
        expect(query).toContain('iterations');
        expect(variables).toEqual({ login: 'acme', after: null });
        expect(result).toEqual({
            projects: [
                {
                    id: 'P_1',
                    title: 'Roadmap',
                    url: 'https://github.com/orgs/acme/projects/1',
                    owner: 'acme',
                    fields: [
                        { id: 'F_status', name: 'Status', type: 'single-select', options: [{ id: 'O_todo', name: 'Todo' }, { id: 'O_done', name: 'Done' }] },
                    ],
                },
            ],
            notes: [],
            nextCursor: 'CURSOR_1',
        });
    });

    it('reports the missing Projects permission instead of failing', async () => {
        const graphql = vi.fn().mockRejectedValue(new Error('Resource not accessible by integration'));
        const service = setupGraphql(graphql);

        const result = await service.listProjectFields(undefined, 'acme/app');

        expect(result.projects).toEqual([]);
        expect(result.notes[0]).toContain('Projects permission');
    });
});

describe('GithubOperationsService.moveProjectItem', () => {
    it('resolves the item on the board and updates the single-select value', async () => {
        const graphql = vi
            .fn()
            .mockResolvedValueOnce({ repository: { item: { projectItems: { nodes: [{ id: 'PVTI_1', project: { id: 'P_1' } }] } } } })
            .mockResolvedValueOnce({ updateProjectV2ItemFieldValue: { projectV2Item: { id: 'PVTI_1' } } });
        const service = setupGraphql(graphql);

        await service.moveProjectItem(undefined, 'acme/app', { number: 7, kind: 'issue', projectId: 'P_1', fieldId: 'F_status', optionId: 'O_done' });

        const [itemQuery, itemVariables] = graphql.mock.calls[0]!;
        expect(itemQuery).toContain('issue(number: $number)');
        expect(itemVariables).toEqual({ owner: 'acme', name: 'app', number: 7 });
        const [mutation, mutationVariables] = graphql.mock.calls[1]!;
        expect(mutation).toContain('updateProjectV2ItemFieldValue');
        expect(mutation).toContain('ProjectV2FieldValue');
        expect(mutationVariables).toEqual({ projectId: 'P_1', itemId: 'PVTI_1', fieldId: 'F_status', value: { singleSelectOptionId: 'O_done' } });
    });

    it('reads a pull request when the kind says so, and refuses an item that is not on the board', async () => {
        const graphql = vi.fn().mockResolvedValue({ repository: { item: { projectItems: { nodes: [] } } } });
        const service = setupGraphql(graphql);

        await expect(service.moveProjectItem(undefined, 'acme/app', { number: 12, kind: 'pull_request', projectId: 'P_1', fieldId: 'F_status', optionId: 'O_done' })).rejects.toThrow(/not on that project board/);
        expect(graphql.mock.calls[0]![0]).toContain('pullRequest(number: $number)');
        expect(graphql).toHaveBeenCalledTimes(1);
    });
});

describe('GithubOperationsService.submitPullRequestReview', () => {
    it('submits the chosen review with its body and returns the state and url', async () => {
        const createReview = vi.fn().mockResolvedValue({ data: { state: 'CHANGES_REQUESTED', html_url: 'https://github.com/acme/app/pull/12#pullrequestreview-2' } });
        const service = setupRest({ pulls: { createReview } });

        const review = await service.submitPullRequestReview(undefined, 'acme/app', 12, { event: 'REQUEST_CHANGES', body: '  Please add a test  ' });

        expect(createReview).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', pull_number: 12, event: 'REQUEST_CHANGES', body: 'Please add a test' });
        expect(review).toEqual({ state: 'CHANGES_REQUESTED', url: 'https://github.com/acme/app/pull/12#pullrequestreview-2' });
    });

    it('omits the body on an approval and requires one for a change request', async () => {
        const createReview = vi.fn().mockResolvedValue({ data: { state: 'APPROVED', html_url: null } });
        const service = setupRest({ pulls: { createReview } });

        await service.submitPullRequestReview(undefined, 'acme/app', 12, { event: 'APPROVE' });
        expect(createReview).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', pull_number: 12, event: 'APPROVE' });

        await expect(service.submitPullRequestReview(undefined, 'acme/app', 12, { event: 'COMMENT', body: '   ' })).rejects.toThrow(/needs a comment body/);
        expect(createReview).toHaveBeenCalledTimes(1);
    });
});

describe('rankDuplicateIssues', () => {
    const candidate = (number: number, title: string, body = '') => ({ number, title, url: `https://github.com/acme/app/issues/${number}`, body, updatedAt: '2026-01-01T00:00:00Z' });

    it('ranks a near-identical title first with high confidence and shared terms', () => {
        const ranked = rankDuplicateIssues('Login fails after session refresh', 'The token is dropped on refresh', [
            candidate(2, 'Unrelated database migration', ''),
            candidate(3, 'Login fails when the session refreshes', 'The token is dropped after a refresh'),
        ]);

        expect(ranked.map((entry) => entry.number)).toEqual([3]);
        expect(ranked[0]!.confidence).toBe('high');
        expect(ranked[0]!.sharedTerms).toContain('refresh');
    });

    it('drops candidates with no meaningful overlap and ignores stop words', () => {
        expect([...tokensOf('The issue is not a problem')]).toEqual([]);
        expect(rankDuplicateIssues('Crash on save', '', [candidate(4, 'Add dark mode')])).toEqual([]);
    });
});

describe('CODEOWNERS', () => {
    const rules = parseCodeowners(`
        # comment
        * @fallback
        /docs/ @docs-team @ada
        *.ts @typescript
    `);

    it('parses rules and ignores comments', () => {
        expect(rules).toEqual([
            { pattern: '*', owners: ['@fallback'] },
            { pattern: '/docs/', owners: ['@docs-team', '@ada'] },
            { pattern: '*.ts', owners: ['@typescript'] },
        ]);
    });

    it('lets the last matching rule win, like GitHub', () => {
        expect(codeownersFor(['docs/setup.ts', 'src/a.ts', 'README.md'], rules)).toEqual(['@typescript', '@fallback']);
    });
});

describe('GithubOperationsService.setProjectItemFieldValue', () => {
    it('writes a text value with the generic field-value input', async () => {
        const graphql = vi
            .fn()
            .mockResolvedValueOnce({ repository: { item: { projectItems: { nodes: [{ id: 'PVTI_1', project: { id: 'P_1' } }] } } } })
            .mockResolvedValueOnce({ updateProjectV2ItemFieldValue: { projectV2Item: { id: 'PVTI_1' } } });
        const service = setupGraphql(graphql);

        await service.setProjectItemFieldValue(undefined, 'acme/app', { number: 7, kind: 'issue', projectId: 'P_1', fieldId: 'F_note', value: { text: 'hello' } });

        const [mutation, variables] = graphql.mock.calls[1]!;
        expect(mutation).toContain('ProjectV2FieldValue');
        expect(variables).toEqual({ projectId: 'P_1', itemId: 'PVTI_1', fieldId: 'F_note', value: { text: 'hello' } });
    });
});

describe('GithubOperationsService.listReviewThreads', () => {
    it('maps threads with their comments, resolved state and code anchor', async () => {
        const graphql = vi.fn().mockResolvedValue({
            repository: {
                pullRequest: {
                    reviewThreads: {
                        nodes: [
                            {
                                id: 'PRT_1',
                                path: 'src/auth.ts',
                                line: 42,
                                isResolved: false,
                                isOutdated: true,
                                comments: { nodes: [{ id: 'C_1', databaseId: 9, body: 'Use <=', createdAt: '2026-01-01T00:00:00Z', url: 'https://github.com/x', author: { login: 'ada' } }] },
                            },
                        ],
                    },
                },
            },
        });
        const service = setupGraphql(graphql);

        const threads = await service.listReviewThreads(undefined, 'acme/app', 12);

        expect(threads).toEqual([
            {
                id: 'PRT_1',
                path: 'src/auth.ts',
                line: 42,
                resolved: false,
                outdated: true,
                comments: [{ id: 'C_1', databaseId: 9, author: 'ada', body: 'Use <=', createdAt: '2026-01-01T00:00:00Z', url: 'https://github.com/x' }],
            },
        ]);
    });
});

describe('GithubOperationsService.replayWebhookDelivery', () => {
    it('re-parses the stored payload and summarizes the resulting events', async () => {
        const github = {
            installationClient: vi.fn(),
            webhookDelivery: vi.fn().mockResolvedValue({
                event: 'issues',
                action: 'opened',
                deliveredAt: '2026-01-01T00:00:00Z',
                payload: {
                    action: 'opened',
                    repository: { full_name: 'acme/app' },
                    issue: { number: 7, title: 'Crash', html_url: 'https://github.com/acme/app/issues/7', body: 'It breaks', labels: [] },
                    sender: { login: 'ada', type: 'User' },
                },
            }),
        };
        const repositories = { findByFullName: vi.fn() };
        const service = new GithubOperationsService(github as never, repositories as never);
        const replay = await service.replayWebhookDelivery(undefined, 'guid-1');

        expect(github.webhookDelivery).toHaveBeenCalledWith('guid-1');
        expect(replay.events).toEqual([{ type: 'work', summary: 'issues.opened on acme/app#7' }]);
        expect(replay.notes[0]).toContain('no job is started');
    });

    it('fails clearly when GitHub no longer keeps the delivery', async () => {
        const github = { installationClient: vi.fn(), webhookDelivery: vi.fn().mockResolvedValue(null) };
        const service = new GithubOperationsService(github as never, { findByFullName: vi.fn() } as never);
        await expect(service.replayWebhookDelivery(undefined, 'gone')).rejects.toThrow(/no longer keeps/);
    });
});

describe('GithubOperationsService.listWorkflows', () => {
    it('lists the dispatchable workflows with their path and state', async () => {
        const listRepoWorkflows = vi.fn().mockResolvedValue({
            data: { workflows: [{ id: 21, name: 'Release', path: '.github/workflows/release.yml', state: 'active' }] },
        });
        const service = setupRest({ actions: { listRepoWorkflows } });

        expect(await service.listWorkflows(undefined, 'acme/app')).toEqual([{ id: 21, name: 'Release', path: '.github/workflows/release.yml', state: 'active' }]);
        expect(listRepoWorkflows).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', per_page: 100 });
    });
});

describe('GithubOperationsService.dispatchWorkflow', () => {
    it('dispatches on the ref with inputs, then reports the run GitHub started', async () => {
        const createWorkflowDispatch = vi.fn().mockResolvedValue({ data: {} });
        const listWorkflowRuns = vi.fn().mockResolvedValue({ data: { workflow_runs: [{ id: 900, html_url: 'https://github.com/acme/app/actions/runs/900' }] } });
        const service = setupRest({ actions: { createWorkflowDispatch, listWorkflowRuns } });

        const run = await service.dispatchWorkflow(undefined, 'acme/app', { workflowId: 'release.yml', ref: 'main', inputs: { channel: 'beta' } });

        expect(createWorkflowDispatch).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', workflow_id: 'release.yml', ref: 'main', inputs: { channel: 'beta' } });
        expect(run).toEqual({ runId: 900, url: 'https://github.com/acme/app/actions/runs/900' });
    });

    it('still reports success when the new run cannot be read yet', async () => {
        const createWorkflowDispatch = vi.fn().mockResolvedValue({ data: {} });
        const listWorkflowRuns = vi.fn().mockRejectedValue(new Error('not indexed yet'));
        const service = setupRest({ actions: { createWorkflowDispatch, listWorkflowRuns } });

        expect(await service.dispatchWorkflow(undefined, 'acme/app', { workflowId: '21', ref: 'main' })).toEqual({ runId: null, url: null });
    });
});

describe('GithubOperationsService.transferIssue and closeIssueWithComment', () => {
    it('splits the target repository and moves the issue', async () => {
        const request = vi.fn().mockResolvedValue({ data: { html_url: 'https://github.com/acme/core/issues/4' } });
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: {}, request }) };
        const service = new GithubOperationsService(github as never, { findByFullName: vi.fn().mockResolvedValue({ fullName: 'acme/app', installationId: 7 }) } as never);

        expect(await service.transferIssue(undefined, 'acme/app', 7, 'acme/core')).toEqual({ url: 'https://github.com/acme/core/issues/4' });
        expect(request).toHaveBeenCalledWith({ method: 'POST', url: '/repos/acme/app/issues/7/transfer', new_owner: 'acme', new_repo: 'core' });
    });

    it('refuses a target that is not owner/name', async () => {
        const service = setupRest({ issues: { transfer: vi.fn() } });
        await expect(service.transferIssue(undefined, 'acme/app', 7, 'core')).rejects.toThrow(/owner\/name/);
    });

    it('closes first, then posts the comment that explains why', async () => {
        const calls: string[] = [];
        const update = vi.fn().mockImplementation(async () => void calls.push('close'));
        const createComment = vi.fn().mockImplementation(async () => void calls.push('comment'));
        const service = setupRest({ issues: { update, createComment } });

        await service.closeIssueWithComment(undefined, 'acme/app', 7, 'issue', 'Closing: fixed in #8');

        expect(calls).toEqual(['close', 'comment']);
        expect(update).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', issue_number: 7, state: 'closed' });
        expect(createComment).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', issue_number: 7, body: 'Closing: fixed in #8' });
    });
});

describe('GithubOperationsService releases and deployments', () => {
    it('lists releases with draft and pre-release state', async () => {
        const listReleases = vi.fn().mockResolvedValue({
            data: [
                { tag_name: 'v2.0.0', name: 'Two', draft: false, prerelease: true, published_at: '2026-01-02T00:00:00Z', html_url: 'https://github.com/acme/app/releases/tag/v2.0.0' },
                { tag_name: 'v1.9.0', name: null, draft: true, prerelease: false, published_at: null, html_url: 'https://github.com/acme/app/releases/tag/v1.9.0' },
            ],
        });
        const service = setupRest({ repos: { listReleases } });

        const releases = await service.listReleases(undefined, 'acme/app', 5);

        expect(listReleases).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', per_page: 5 });
        expect(releases).toEqual([
            { tag: 'v2.0.0', name: 'Two', draft: false, prerelease: true, publishedAt: '2026-01-02T00:00:00Z', url: 'https://github.com/acme/app/releases/tag/v2.0.0' },
            { tag: 'v1.9.0', name: 'v1.9.0', draft: true, prerelease: false, publishedAt: null, url: 'https://github.com/acme/app/releases/tag/v1.9.0' },
        ]);
    });

    it('lists deployments with the state of their latest status and stays pending without one', async () => {
        const listDeployments = vi.fn().mockResolvedValue({
            data: [
                { id: 1, environment: 'production', ref: 'main', created_at: '2026-01-01T00:00:00Z' },
                { id: 2, environment: 'staging', ref: 'dev', created_at: '2026-01-01T00:00:00Z' },
            ],
        });
        const listDeploymentStatuses = vi
            .fn()
            .mockResolvedValueOnce({ data: [{ state: 'success', environment_url: 'https://acme.example' }] })
            .mockResolvedValueOnce({ data: [] });
        const service = setupRest({ repos: { listDeployments, listDeploymentStatuses } });

        const deployments = await service.listDeployments(undefined, 'acme/app', 5);

        expect(deployments).toEqual([
            { id: 1, environment: 'production', ref: 'main', state: 'success', url: 'https://acme.example', createdAt: '2026-01-01T00:00:00Z' },
            { id: 2, environment: 'staging', ref: 'dev', state: 'pending', url: null, createdAt: '2026-01-01T00:00:00Z' },
        ]);
    });
});

describe('GithubOperationsService.createRelease', () => {
    it('creates the release on the tag with its name, body and flags, and returns the mapped row', async () => {
        const createRelease = vi.fn().mockResolvedValue({
            data: { tag_name: 'v3.0.0', name: 'Three', draft: true, prerelease: true, published_at: null, html_url: 'https://github.com/acme/app/releases/tag/v3.0.0' },
        });
        const service = setupRest({ repos: { createRelease } });

        const release = await service.createRelease(undefined, 'acme/app', { tag: 'v3.0.0', name: 'Three', body: 'Notes', draft: true, prerelease: true });

        expect(createRelease).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', tag_name: 'v3.0.0', name: 'Three', body: 'Notes', draft: true, prerelease: true });
        expect(release).toEqual({ tag: 'v3.0.0', name: 'Three', draft: true, prerelease: true, publishedAt: null, url: 'https://github.com/acme/app/releases/tag/v3.0.0' });
    });
});

describe('GithubOperationsService.listCheckAnnotations', () => {
    it('maps file, line range, level and message', async () => {
        const listAnnotations = vi.fn().mockResolvedValue({
            data: [
                { path: 'src/auth.ts', start_line: 42, end_line: 44, annotation_level: 'failure', title: 'Token check', message: 'Use <= here', raw_details: null },
                { path: 'src/db.ts', start_line: null, end_line: 8, annotation_level: 'warning', title: null, message: 'N+1' },
            ],
        });
        const service = setupRest({ checks: { listAnnotations } });

        const result = await service.listCheckAnnotations(undefined, 'acme/app', 99);

        expect(listAnnotations).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', check_run_id: 99, per_page: 100 });
        expect(result.annotations).toEqual([
            { file: 'src/auth.ts', line: 42, endLine: 44, level: 'failure', title: 'Token check', message: 'Use <= here' },
            { file: 'src/db.ts', line: 8, endLine: 8, level: 'warning', title: null, message: 'N+1' },
        ]);
        expect(result.total).toBe(2);
    });
});

describe('GithubOperationsService.failedJobLogs', () => {
    it('downloads the failed job log and keeps a bounded tail', async () => {
        const listJobsForWorkflowRun = vi.fn().mockResolvedValue({
            data: { jobs: [{ id: 1, name: 'build', conclusion: 'success', html_url: 'https://github.com/job/1' }, { id: 2, name: 'test', conclusion: 'failure', html_url: 'https://github.com/job/2' }] },
        });
        const downloadJobLogsForWorkflowRun = vi.fn().mockResolvedValue({ data: `${'noise\n'.repeat(200)}FAIL: expected 1 to be 2` });
        const service = setupRest({ actions: { listJobsForWorkflowRun, downloadJobLogsForWorkflowRun } });

        const logs = await service.failedJobLogs(undefined, 'acme/app', 5, { maxChars: 500 });

        expect(downloadJobLogsForWorkflowRun).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', job_id: 2 });
        expect(logs.jobId).toBe(2);
        expect(logs.jobName).toBe('test');
        expect(logs.truncated).toBe(true);
        expect(logs.excerpt.startsWith('…\n')).toBe(true);
        expect(logs.excerpt).toContain('FAIL: expected 1 to be 2');
        expect(logs.excerpt.length).toBeLessThanOrEqual(502);
    });

    it('refuses clearly when the run has no failed job', async () => {
        const listJobsForWorkflowRun = vi.fn().mockResolvedValue({ data: { jobs: [{ id: 1, name: 'build', conclusion: 'success' }] } });
        const service = setupRest({ actions: { listJobsForWorkflowRun } });

        await expect(service.failedJobLogs(undefined, 'acme/app', 5)).rejects.toThrow(/no failed job/);
    });
});

describe('GithubOperationsService.addProjectItem', () => {
    it('links an existing issue and writes its default field', async () => {
        const graphql = vi
            .fn()
            .mockResolvedValueOnce({ repository: { item: { id: 'I_7', url: 'https://github.com/acme/app/issues/7' } } })
            .mockResolvedValueOnce({ addProjectV2ItemById: { item: { id: 'PVTI_7' } } })
            .mockResolvedValueOnce({ updateProjectV2ItemFieldValue: { projectV2Item: { id: 'PVTI_7' } } });
        const service = setupGraphql(graphql);

        const result = await service.addProjectItem(undefined, 'acme/app', {
            projectId: 'P_1',
            number: 7,
            kind: 'issue',
            fieldDefaults: [{ fieldId: 'F_status', value: { optionId: 'O_todo' } }],
        });

        expect(graphql.mock.calls[1]![0]).toContain('addProjectV2ItemById');
        expect(graphql.mock.calls[1]![1]).toEqual({ projectId: 'P_1', contentId: 'I_7' });
        expect(graphql.mock.calls[2]![1]).toEqual({ projectId: 'P_1', itemId: 'PVTI_7', fieldId: 'F_status', value: { singleSelectOptionId: 'O_todo' } });
        expect(result).toEqual({ itemId: 'PVTI_7', url: 'https://github.com/acme/app/issues/7', draft: false, notes: [] });
    });

    it('creates a draft issue and reports a refused field default without losing the item', async () => {
        const graphql = vi
            .fn()
            .mockResolvedValueOnce({ addProjectV2DraftIssue: { projectItem: { id: 'PVTI_new' } } })
            .mockRejectedValueOnce(new Error('Field not found'));
        const service = setupGraphql(graphql);

        const result = await service.addProjectItem(undefined, 'acme/app', {
            projectId: 'P_1',
            title: 'Draft title',
            body: 'Draft body',
            fieldDefaults: [{ fieldId: 'F_missing', value: { text: 'x' } }],
        });

        expect(graphql.mock.calls[0]![1]).toEqual({ projectId: 'P_1', title: 'Draft title', body: 'Draft body' });
        expect(result.draft).toBe(true);
        expect(result.notes[0]).toContain('Field F_missing: Field not found');
    });

    it('refuses a draft without a title', async () => {
        const graphql = vi.fn();
        const service = setupGraphql(graphql);

        await expect(service.addProjectItem(undefined, 'acme/app', { projectId: 'P_1', title: '  ' })).rejects.toThrow(/needs a title/);
        expect(graphql).not.toHaveBeenCalled();
    });
});

describe('GithubOperationsService.relationshipGraph', () => {
    it('links the parent, sub-issues, cross-references and dependency links in one compact graph', async () => {
        const get = vi.fn().mockResolvedValue({
            data: { number: 7, title: 'Crash on save', html_url: 'https://github.com/acme/app/issues/7', state: 'open' },
        });
        const getParent = vi.fn().mockResolvedValue({ data: { number: 5, title: 'Save errors', html_url: 'https://github.com/acme/app/issues/5', state: 'open' } });
        const listSubIssues = vi.fn().mockResolvedValue({
            data: [
                { number: 8, title: 'Repro on Windows', html_url: 'https://github.com/acme/app/issues/8', state: 'open' },
                { number: 9, title: 'Fix save', html_url: 'https://github.com/acme/app/pull/9', state: 'closed', pull_request: {} },
            ],
        });
        const listEventsForTimeline = vi.fn().mockResolvedValue({
            data: [
                { event: 'cross-referenced', source: { issue: { number: 12, title: 'Related report', html_url: 'https://github.com/acme/app/issues/12', state: 'open' } } },
                { event: 'cross-referenced', source: { issue: { number: 14, title: 'Fix save', html_url: 'https://github.com/acme/app/pull/14', state: 'open', pull_request: {} } } },
                { event: 'blocked-by-added', blocked_by: { number: 13, title: 'Schema migration', html_url: 'https://github.com/acme/app/issues/13', state: 'open' } },
                { event: 'labeled' },
            ],
        });
        const service = setupRest({ issues: { get, getParent, listSubIssues, listEventsForTimeline } });

        const graph = await service.relationshipGraph(undefined, 'acme/app', 7);

        expect(graph.item.ref).toBe('acme/app#7');
        expect(graph.nodes.map((node) => node.ref).sort()).toEqual(['acme/app#12', 'acme/app#13', 'acme/app#14', 'acme/app#5', 'acme/app#7', 'acme/app#8', 'acme/app#9']);
        expect(graph.edges).toEqual([
            { from: 'acme/app#5', to: 'acme/app#7', relation: 'parent' },
            { from: 'acme/app#7', to: 'acme/app#8', relation: 'sub-issue' },
            { from: 'acme/app#7', to: 'acme/app#9', relation: 'sub-issue' },
            { from: 'acme/app#7', to: 'acme/app#12', relation: 'cross-reference', label: 'mention' },
            { from: 'acme/app#7', to: 'acme/app#14', relation: 'linked', label: 'pull request' },
            { from: 'acme/app#7', to: 'acme/app#13', relation: 'linked', label: 'blocked by' },
        ]);
        expect(graph.nodes.find((node) => node.ref === 'acme/app#9')?.kind).toBe('pull_request');
    });
});

describe('repositoryPermissionMatrix', () => {
    it('reports the effective level per repository and what each missing grant blocks', () => {
        const matrix = repositoryPermissionMatrix({
            permissions: { contents: 'write', issues: 'read', pull_requests: 'write', organization_projects: 'read' },
            repositories: [{ fullName: 'acme/app', private: true, installationId: 7 }],
            installations: [{ installationId: 7, suspended: false }],
        });

        expect(matrix.repositories[0]!.permissions).toEqual({ contents: 'write', issues: 'read', pull_requests: 'write', actions: null, projects: 'read' });
        expect(matrix.repositories[0]!.missing).toEqual([{ permission: 'issues: write', effect: 'comment, label, assign and close issues' }, { permission: 'actions: write', effect: 'read job logs and re-run or cancel workflow runs' }]);
        expect(matrix.repositories[0]!.notes).toEqual([]);
    });

    it('notes a suspended installation and an App whose permissions were never read', () => {
        const matrix = repositoryPermissionMatrix({
            permissions: null,
            repositories: [{ fullName: 'acme/app', installationId: 7 }],
            installations: [{ installationId: 7, suspended: true }],
        });

        expect(matrix.notes[0]).toContain('did not report the App permissions');
        expect(matrix.repositories[0]!.notes[0]).toContain('suspended');
        expect(matrix.repositories[0]!.missing.map((gap) => gap.permission)).toEqual(['contents: write', 'issues: write', 'pull_requests: write', 'actions: write', 'projects: read']);
    });
});

const ISSUE_FORM = `name: Bug report
description: Something is broken
title: "[Bug]: "
labels: ["bug", "needs-triage"]
body:
  - type: markdown
    attributes:
      value: |
        Thanks for the report.
  - type: input
    id: version
    attributes:
      label: Version
      description: The release you run
    validations:
      required: true
  - type: textarea
    id: steps
    attributes:
      label: Steps to reproduce
  - type: dropdown
    id: area
    attributes:
      label: Area
      options:
        - api
        - web
`;

describe('parseIssueTemplate', () => {
    it('reads an issue form: name, title, labels and the fields an author fills in', () => {
        expect(parseIssueTemplate('bug.yml', ISSUE_FORM)).toEqual({
            id: 'bug.yml',
            name: 'Bug report',
            description: 'Something is broken',
            title: '[Bug]:',
            labels: ['bug', 'needs-triage'],
            body: '',
            fields: [
                { id: 'version', label: 'Version', type: 'input', required: true, description: 'The release you run', options: [] },
                { id: 'steps', label: 'Steps to reproduce', type: 'textarea', required: false, description: null, options: [] },
                { id: 'area', label: 'Area', type: 'dropdown', required: false, description: null, options: ['api', 'web'] },
            ],
        });
    });

    it('reads a markdown template from its front matter', () => {
        const markdown = ['---', 'name: Feature request', 'about: Suggest an idea', 'labels: enhancement, ui', '---', '', '## Why', '', 'Some text', ''].join('\n');
        expect(parseIssueTemplate('feature.md', markdown)).toMatchObject({
            name: 'Feature request',
            description: null,
            labels: ['enhancement', 'ui'],
            fields: [],
            body: '## Why\n\nSome text',
        });
    });

    it('returns null for a file that is not a template', () => {
        expect(parseIssueTemplate('notes.txt', 'hello')).toBeNull();
        expect(parseIssueTemplate('plain.md', 'no front matter')).toBeNull();
    });
});

describe('renderIssueTemplateBody', () => {
    const template = parseIssueTemplate('bug.yml', ISSUE_FORM)!;

    it('writes one section per filled field, in the form order, and keeps unknown keys', () => {
        expect(renderIssueTemplateBody(template, { steps: 'click', version: '2.1', extra: 'note' })).toBe('### Version\n\n2.1\n\n### Steps to reproduce\n\nclick\n\n### extra\n\nnote');
    });

    it('refuses when a required field is empty', () => {
        expect(() => renderIssueTemplateBody(template, { steps: 'click' })).toThrow(/"Version" is required/);
    });
});

describe('GithubOperationsService.createIssueFromTemplate', () => {
    const repositories = { findByFullName: vi.fn().mockResolvedValue({ fullName: 'acme/app', installationId: 7 }) };

    it('reads the template file and opens the issue with its labels', async () => {
        const getContent = vi
            .fn()
            .mockResolvedValueOnce({ data: [{ type: 'file', name: 'bug.yml', path: '.github/ISSUE_TEMPLATE/bug.yml' }, { type: 'file', name: 'config.yml', path: '.github/ISSUE_TEMPLATE/config.yml' }] })
            .mockResolvedValueOnce({ data: { content: Buffer.from(ISSUE_FORM).toString('base64') } });
        const create = vi.fn().mockResolvedValue({ data: { number: 9, html_url: 'https://github.com/acme/app/issues/9' } });
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: { repos: { getContent }, issues: { create } } }) };
        const service = new GithubOperationsService(github as never, repositories as never);

        const created = await service.createIssueFromTemplate(undefined, 'acme/app', { templateId: 'bug.yml', fields: { version: '2.1', steps: 'click' } });

        expect(created).toEqual({ number: 9, url: 'https://github.com/acme/app/issues/9' });
        expect(create).toHaveBeenCalledWith({
            owner: 'acme',
            repo: 'app',
            title: '[Bug]:',
            body: '### Version\n\n2.1\n\n### Steps to reproduce\n\nclick',
            labels: ['bug', 'needs-triage'],
        });
    });

    it('names a template that does not exist', async () => {
        const getContent = vi.fn().mockResolvedValue({ data: [] });
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: { repos: { getContent } } }) };
        const service = new GithubOperationsService(github as never, repositories as never);
        await expect(service.createIssueFromTemplate(undefined, 'acme/app', { templateId: 'nope.yml' })).rejects.toThrow(/No issue template/);
    });
});

describe('GithubOperationsService auto-merge', () => {
    const repositories = { findByFullName: vi.fn().mockResolvedValue({ fullName: 'acme/app', installationId: 7 }) };
    const pull = (auto_merge: unknown, mergeable: boolean | null) => ({ data: { node_id: 'PR_1', auto_merge, mergeable } });

    it('reports the current state and says when mergeability is still computing', async () => {
        const get = vi.fn().mockResolvedValue(pull(null, null));
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: { pulls: { get } }, graphql: vi.fn() }) };
        const service = new GithubOperationsService(github as never, repositories as never);

        const state = await service.pullRequestAutoMerge(undefined, 'acme/app', 12);

        expect(state).toMatchObject({ number: 12, enabled: false, method: null, enabledBy: null, mergeable: null });
        expect(state!.notes[0]).toContain('still computing');
    });

    it('enables auto-merge through GraphQL and reports the state GitHub then shows', async () => {
        const get = vi.fn().mockResolvedValueOnce(pull(null, false)).mockResolvedValueOnce(pull({ merge_method: 'squash', enabled_by: { login: 'ana' } }, true));
        const graphql = vi.fn().mockResolvedValue({ enablePullRequestAutoMerge: { pullRequest: { number: 12 } } });
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: { pulls: { get } }, graphql }) };
        const service = new GithubOperationsService(github as never, repositories as never);

        const state = await service.setPullRequestAutoMerge(undefined, 'acme/app', 12, { enabled: true, method: 'squash' });

        expect(graphql.mock.calls[0]![1]).toEqual({ pullRequestId: 'PR_1', mergeMethod: 'SQUASH' });
        expect(state).toMatchObject({ enabled: true, method: 'squash', enabledBy: 'ana', mergeable: true });
    });

    it('disables auto-merge through the other mutation', async () => {
        const get = vi.fn().mockResolvedValueOnce(pull({ merge_method: 'merge' }, true)).mockResolvedValueOnce(pull(null, true));
        const graphql = vi.fn().mockResolvedValue({});
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: { pulls: { get } }, graphql }) };
        const service = new GithubOperationsService(github as never, repositories as never);

        const state = await service.setPullRequestAutoMerge(undefined, 'acme/app', 12, { enabled: false });

        expect(String(graphql.mock.calls[0]![0])).toContain('disablePullRequestAutoMerge');
        expect(state.enabled).toBe(false);
    });
});

describe('GithubOperationsService.branchProtection', () => {
    const repositories = { findByFullName: vi.fn().mockResolvedValue({ fullName: 'acme/app', installationId: 7 }) };

    it('summarizes checks, reviews, restrictions and the flags', async () => {
        const request = vi.fn().mockResolvedValue({
            data: {
                required_status_checks: { strict: true, contexts: ['ci'] },
                required_pull_request_reviews: { required_approving_review_count: 2, dismiss_stale_reviews: true, require_code_owner_reviews: true, require_last_push_approval: false },
                enforce_admins: { enabled: true },
                restrictions: { users: [{ login: 'ana' }], teams: [{ slug: 'core' }], apps: [{ slug: 'ci' }] },
                allow_force_pushes: { enabled: false },
                required_linear_history: { enabled: true },
            },
        });
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: {}, request }) };
        const service = new GithubOperationsService(github as never, repositories as never);

        expect(await service.branchProtection(undefined, 'acme/app', 'main')).toEqual({
            branch: 'main',
            protected: true,
            requiredChecks: { strict: true, contexts: ['ci'] },
            requiredReviews: { count: 2, dismissStale: true, requireCodeOwners: true, requireLastPushApproval: false },
            enforceAdmins: true,
            restrictions: { users: ['ana'], teams: ['core'], apps: ['ci'] },
            allowForcePushes: false,
            requiredLinearHistory: true,
            notes: [],
        });
        expect(request).toHaveBeenCalledWith('GET /repos/{owner}/{repo}/branches/{branch}/protection', { owner: 'acme', repo: 'app', branch: 'main' });
    });

    it('reports an unprotected branch instead of failing', async () => {
        const request = vi.fn().mockRejectedValue(Object.assign(new Error('Not Found'), { status: 404 }));
        const github = { installationClient: vi.fn().mockResolvedValue({ rest: {}, request }) };
        const service = new GithubOperationsService(github as never, repositories as never);

        const rule = await service.branchProtection(undefined, 'acme/app', 'main');

        expect(rule.protected).toBe(false);
        expect(rule.notes[0]).toContain('No branch protection rule');
    });
});
