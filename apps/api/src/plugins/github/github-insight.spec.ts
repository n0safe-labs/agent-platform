import { describe, expect, it, vi } from 'vitest';
import { foldChecks, GithubInsight } from './github-insight';

const pull = (n: number, extra: Record<string, unknown> = {}) => ({
    number: n,
    title: `Change ${n}`,
    user: { login: n % 2 ? 'ada' : 'bob' },
    state: 'open',
    merged_at: null,
    draft: false,
    updated_at: '2026-01-01T00:00:00Z',
    html_url: `https://github.com/a/b/pull/${n}`,
    head: { ref: `feat-${n}`, sha: `sha${n}` },
    base: { ref: 'main', sha: 'base' },
    labels: [{ name: 'bug' }, 'plain'],
    ...extra,
});

function fake(overrides: Record<string, unknown> = {}) {
    const rest = {
        pulls: { list: vi.fn().mockResolvedValue({ data: [pull(1), pull(2, { state: 'closed', merged_at: '2026-01-02T00:00:00Z', draft: true })] }), get: vi.fn() },
        checks: { listForRef: vi.fn().mockResolvedValue({ data: { check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] } }) },
        repos: {
            getCombinedStatusForRef: vi.fn().mockResolvedValue({ data: { statuses: [] } }),
            listCommits: vi.fn(),
            listReleases: vi.fn(),
            listBranches: vi.fn(),
        },
        ...overrides,
    };
    const insight = new GithubInsight(async () => ({ rest }) as never);
    return { rest, insight };
}

describe('foldChecks', () => {
    const run = (conclusion: string | null, status = 'completed', extra = {}) => ({ name: `r-${conclusion}-${status}`, status, conclusion, ...extra });

    it('is none when empty', () => expect(foldChecks('x', [], []).state).toBe('none'));
    it('is success when all success/neutral/skipped', () => expect(foldChecks('x', [run('success'), run('neutral'), run('skipped')], []).state).toBe('success'));
    it('is failure for any failing conclusion', () => {
        for (const bad of ['failure', 'cancelled', 'timed_out', 'action_required']) expect(foldChecks('x', [run('success'), run(bad)], []).state).toBe('failure');
    });
    it('is pending for queued/in_progress, but failure wins', () => {
        expect(foldChecks('x', [run('success'), run(null, 'queued')], []).state).toBe('pending');
        expect(foldChecks('x', [run(null, 'in_progress'), run('failure')], []).state).toBe('failure');
    });
    it('folds legacy statuses in', () => {
        const report = foldChecks('x', [run('success')], [{ context: 'jenkins', state: 'pending', description: 'building\nmore', target_url: 'http://j' }]);
        expect(report.state).toBe('pending');
        expect(report.items[1]).toMatchObject({ name: 'jenkins', status: 'pending', url: 'http://j', summary: 'building' });
        expect(foldChecks('x', [], [{ context: 'c', state: 'error' }]).state).toBe('failure');
    });
    it('takes the summary from output.title, else the first line of output.summary, cut to 160', () => {
        const items = foldChecks('x', [run('failure', 'completed', { output: { title: 'Tests failed' } }), run('failure', 'completed', { name: 'b', output: { title: '', summary: `\n${'x'.repeat(300)}\nsecond` } })], []).items;
        expect(items[0].summary).toBe('Tests failed');
        expect(items[1].summary).toHaveLength(160);
    });
});

describe('GithubInsight', () => {
    it('maps pull requests (merged, draft, labels, author) and attaches check states for small lists', async () => {
        const { insight, rest } = fake();
        const out = await insight.listPullRequests({ repository: 'a/b', state: 'all', limit: 10 });
        expect(rest.pulls.list).toHaveBeenCalledWith(expect.objectContaining({ owner: 'a', repo: 'b', state: 'all', per_page: 10 }));
        expect(out[0]).toMatchObject({ number: 1, state: 'open', author: 'ada', draft: false, labels: ['bug', 'plain'], checks: 'success', headRef: 'feat-1', baseRef: 'main' });
        expect(out[1]).toMatchObject({ state: 'merged', draft: true });
    });

    it('does not fetch checks when limit > 15, and filters by author/query client-side', async () => {
        const { insight, rest } = fake();
        const out = await insight.listPullRequests({ repository: 'a/b', limit: 30, author: '@ADA', query: 'change' });
        expect(rest.checks.listForRef).not.toHaveBeenCalled();
        expect(rest.pulls.list).toHaveBeenCalledWith(expect.objectContaining({ per_page: 100 }));
        expect(out.map((pr) => pr.number)).toEqual([1]);
        expect(out[0].checks).toBeNull();
    });

    it('keeps a row with null checks when the checks call fails', async () => {
        const { insight } = fake({ checks: { listForRef: vi.fn().mockRejectedValue(new Error('boom')) } });
        const out = await insight.listPullRequests({ repository: 'a/b', limit: 5 });
        expect(out).toHaveLength(2);
        expect(out.every((pr) => pr.checks === null)).toBe(true);
    });

    it('stops fetching checks after the 4s budget', async () => {
        let clock = 0;
        const rest = {
            pulls: { list: vi.fn().mockResolvedValue({ data: [pull(1), pull(2), pull(3), pull(4), pull(5), pull(6)] }) },
            checks: {
                listForRef: vi.fn().mockImplementation(async () => {
                    clock += 3000;
                    return { data: { check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] } };
                }),
            },
            repos: { getCombinedStatusForRef: vi.fn().mockResolvedValue({ data: { statuses: [] } }) },
        };
        const insight = new GithubInsight(async () => ({ rest }) as never, () => clock);
        const out = await insight.listPullRequests({ repository: 'a/b', limit: 6 });
        // every call burns 3s of the 4s budget: the rest are skipped, their rows stay with an unknown state
        expect(rest.checks.listForRef.mock.calls.length).toBeLessThan(6);
        expect(out).toHaveLength(6);
        expect(out[5].checks).toBeNull();
    });

    it('maps a pull request detail, cuts the body, keeps mergeable null, and 404 is null', async () => {
        const get = vi.fn().mockResolvedValue({ data: pull(7, { body: 'y'.repeat(2000), additions: 3, deletions: 1, changed_files: 2, commits: 4, mergeable: null, requested_reviewers: [{ login: 'cy' }] }) });
        const { insight } = fake({ pulls: { get } });
        const detail = await insight.getPullRequest({ repository: 'a/b', number: 7 });
        expect(detail).toMatchObject({ number: 7, additions: 3, changedFiles: 2, commits: 4, mergeable: null, reviewers: ['cy'], headSha: 'sha7', baseSha: 'base', checks: 'success' });
        expect(detail!.body).toHaveLength(1500);
        get.mockRejectedValueOnce(Object.assign(new Error('nf'), { status: 404 }));
        expect(await insight.getPullRequest({ repository: 'a/b', number: 8 })).toBeNull();
        get.mockRejectedValueOnce(Object.assign(new Error('nope'), { status: 500 }));
        await expect(insight.getPullRequest({ repository: 'a/b', number: 8 })).rejects.toThrow('nope');
    });

    it('maps commits, releases and branches', async () => {
        const { insight, rest } = fake();
        rest.repos.listCommits.mockResolvedValue({ data: [{ sha: 's1', html_url: 'u', author: null, commit: { message: 'fix\n\nbody', author: { name: 'Ada', date: '2026-01-01' } } }] });
        rest.repos.listReleases.mockResolvedValue({ data: [{ tag_name: 'v1', name: null, published_at: null, created_at: '2026-02-01', prerelease: true, html_url: 'r' }] });
        rest.repos.listBranches.mockResolvedValue({ data: [{ name: 'main' }, { name: 'feat/x' }, { name: 'feat/y' }] });
        expect(await insight.listCommits({ repository: 'a/b', ref: 'main', since: '2026-01-01', path: 'src' })).toEqual([{ sha: 's1', message: 'fix', author: 'Ada', date: '2026-01-01', url: 'u' }]);
        expect(rest.repos.listCommits).toHaveBeenCalledWith(expect.objectContaining({ sha: 'main', since: '2026-01-01', path: 'src' }));
        expect(await insight.listReleases({ repository: 'a/b' })).toEqual([{ tag: 'v1', name: 'v1', date: '2026-02-01', prerelease: true, url: 'r' }]);
        expect(await insight.listBranches({ repository: 'a/b', query: 'FEAT', limit: 1 })).toEqual(['feat/x']);
    });

    it('checksFor folds runs and statuses; unknown ref is null; a missing statuses permission is tolerated', async () => {
        const { insight, rest } = fake();
        rest.repos.getCombinedStatusForRef.mockRejectedValue(new Error('403'));
        expect((await insight.checksFor({ repository: 'a/b', ref: 'main' }))!.state).toBe('success');
        rest.checks.listForRef.mockRejectedValue(Object.assign(new Error('nf'), { status: 422 }));
        expect(await insight.checksFor({ repository: 'a/b', ref: 'zzz' })).toBeNull();
    });
});
