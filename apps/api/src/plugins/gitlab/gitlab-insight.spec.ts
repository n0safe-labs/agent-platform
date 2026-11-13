import { describe, expect, it, vi } from 'vitest';
import { GitlabClient, GitlabError } from './gitlab.client';
import { GitlabInsight } from './gitlab-insight';

function setup(routes: Record<string, unknown>) {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
        const path = url.replace('https://gl.test/api/v4', '');
        calls.push(path);
        const key = Object.keys(routes).find((route) => path.startsWith(route));
        const answer = key ? routes[key] : 404;
        if (typeof answer === 'number') return new Response('{}', { status: answer });
        return new Response(JSON.stringify(answer), { status: 200 });
    });
    const client = new GitlabClient({ baseUrl: 'https://gl.test', token: 'tok', webhookSecret: 's' }, fetchImpl as never);
    return { calls, insight: new GitlabInsight(async () => client) };
}

const mr = { iid: 3, title: 'Add x', state: 'opened', draft: true, updated_at: '2026-01-01', web_url: 'w', source_branch: 'f', target_branch: 'main', labels: ['a'], author: { username: 'ada' }, head_pipeline: { status: 'failed' } };

describe('GitlabInsight', () => {
    it('maps merge requests and passes state/author/search', async () => {
        const { insight, calls } = setup({ '/projects/g%2Fp/merge_requests': [mr, { ...mr, iid: 4, state: 'merged', draft: false, head_pipeline: null }] });
        const out = await insight.listPullRequests({ repository: 'g/p', state: 'all', author: '@ada', query: 'x', limit: 5 });
        expect(calls[0]).toContain('state=all');
        expect(calls[0]).toContain('author_username=ada');
        expect(calls[0]).toContain('search=x');
        expect(out[0]).toMatchObject({ number: 3, state: 'open', draft: true, author: 'ada', headRef: 'f', baseRef: 'main', checks: 'failure', labels: ['a'] });
        expect(out[1]).toMatchObject({ state: 'merged', checks: null });
    });

    it('maps a merge request detail; unknown is null', async () => {
        const { insight } = setup({ '/projects/g%2Fp/merge_requests/3': { ...mr, description: 'd'.repeat(2000), merge_status: 'cannot_be_merged', sha: 'h', reviewers: [{ username: 'cy' }], changes_count: '4' } });
        expect(await insight.getPullRequest({ repository: 'g/p', number: 3 })).toMatchObject({ mergeable: false, headSha: 'h', reviewers: ['cy'], changedFiles: 4 });
        expect(await insight.getPullRequest({ repository: 'g/p', number: 9 })).toBeNull();
    });

    it('maps commits, releases and branches; a missing project gives empty lists', async () => {
        const { insight } = setup({
            '/projects/g%2Fp/repository/commits': [{ id: 'abc', title: 'fix', author_name: 'Ada', committed_date: '2026-01-01', web_url: 'c' }],
            '/projects/g%2Fp/releases': [{ tag_name: 'v1', name: '', released_at: '2026-02-01', upcoming_release: false }],
            '/projects/g%2Fp/repository/branches': [{ name: 'main' }],
        });
        expect(await insight.listCommits({ repository: 'g/p' })).toEqual([{ sha: 'abc', message: 'fix', author: 'Ada', date: '2026-01-01', url: 'c' }]);
        expect(await insight.listReleases({ repository: 'g/p' })).toEqual([{ tag: 'v1', name: 'v1', date: '2026-02-01', prerelease: false, url: 'https://gl.test/g/p/-/releases/v1' }]);
        expect(await insight.listBranches({ repository: 'g/p', query: 'ma' })).toEqual(['main']);
        expect(await insight.listBranches({ repository: 'missing/x' })).toEqual([]);
    });

    it('turns pipeline jobs into checks', async () => {
        const { insight, calls } = setup({
            '/projects/g%2Fp/pipelines/9/jobs': [
                { name: 'lint', stage: 'test', status: 'success' },
                { name: 'e2e', stage: 'test', status: 'failed', failure_reason: 'script_failure' },
                { name: 'opt', status: 'failed', allow_failure: true },
            ],
            '/projects/g%2Fp/pipelines': [{ id: 9, status: 'failed' }],
        });
        const report = await insight.checksFor({ repository: 'g/p', ref: 'main' });
        expect(calls[0]).toContain('ref=main');
        expect(report).toMatchObject({ ref: 'main', state: 'failure' });
        expect(report!.items.map((item) => item.status)).toEqual(['success', 'failure', 'skipped']);
        expect(report!.items[1].summary).toBe('script_failure');
    });

    it('uses sha= for a commit, and no pipeline means state none', async () => {
        const { insight, calls } = setup({ '/projects/g%2Fp/pipelines': [] });
        expect(await insight.checksFor({ repository: 'g/p', ref: 'a'.repeat(40) })).toEqual({ ref: 'a'.repeat(40), state: 'none', items: [] });
        expect(calls[0]).toContain('sha=');
    });

    it('lets real problems (bad token) surface', async () => {
        const { insight } = setup({ '/projects': 401 });
        await expect(insight.listCommits({ repository: 'g/p' })).rejects.toBeInstanceOf(GitlabError);
    });
});
