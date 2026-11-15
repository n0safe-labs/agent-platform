import { describe, expect, it, vi } from 'vitest';
import { GithubOperationsService } from './github-operations.service';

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
                    { name: 'ci', status: 'completed', conclusion: 'success', html_url: 'https://github.com/acme/app/runs/1', details_url: 'https://ci', output: { title: 'All green', summary: 'ok' } },
                    { name: 'lint', status: 'in_progress', conclusion: null, html_url: null, details_url: 'https://ci/2', output: null },
                ],
            },
        });
        const service = setupRest({ checks: { listForRef } });

        const checks = await service.listCheckRuns(undefined, 'acme/app', 'refs/pull/5/head');

        expect(listForRef).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', ref: 'refs/pull/5/head', per_page: 100 });
        expect(checks).toEqual([
            { name: 'ci', state: 'completed', conclusion: 'success', url: 'https://github.com/acme/app/runs/1', summary: 'All green' },
            { name: 'lint', state: 'in_progress', conclusion: null, url: 'https://ci/2', summary: null },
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

describe('GithubOperationsService.milestones', () => {
    it('lists open and closed milestones, null-safe on the due date', async () => {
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
