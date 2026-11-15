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
