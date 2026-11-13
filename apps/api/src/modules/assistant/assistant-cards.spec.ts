import { describe, expect, it } from 'vitest';
import { assistantCardSchema } from '@agent-platform/api-contracts';
import { cardFacts, checksCard, commitsCard, environmentsCard, formatDuration, inboxCard, jobCard, jobsCard, knowledgeCard, projectsCard, proposalCard, pullRequestCard, pullRequestsCard, refusedCard, releasesCard, savedCard, statsCard, testRunsCard, toolLabel, trimArgs } from './assistant-cards';

const env = { scope: 'global', name: 'staging', kind: 'staging', baseUrl: 'https://user:pw@stg.example.com/app?token=abc', apiUrl: 'https://api.example.com', endpoints: [{ name: 'admin', url: 'https://admin.example.com' }], facts: { region: 'eu', apiKey: 'zzz', build: 'sk-abcdefghijkl1234' }, status: 'confirmed', lastResult: 'passed', protected: false };
const job = { id: '11111111-1111-1111-1111-111111111111', state: 'RUNNING', role: 'reviewer', issueTitle: 'Review PR 103', repositoryFullName: 'N0SAFE/deployer', resultSummary: 'x'.repeat(900) };

describe('card builders produce the contract shape', () => {
    it('projects', () => {
        const card = projectsCard('deployer', [{ platform: 'github', id: 'N0SAFE/deployer', label: 'N0SAFE/deployer', scope: true, repository: true }]);
        expect(assistantCardSchema.parse(card)).toMatchObject({ type: 'projects', query: 'deployer', items: [{ label: 'N0SAFE/deployer', scope: null, platform: 'github', repository: null, note: 'Work project and code repository' }] });
        expect(projectsCard(undefined, [])).toMatchObject({ query: '' });
    });

    it('environments strip credentials and mask secrets', () => {
        const card = assistantCardSchema.parse(environmentsCard([env]));
        const item = (card as { items: Array<{ urls: Array<{ label: string; url: string }>; facts: Array<{ key: string; value: string }>; protected: boolean }> }).items[0]!;
        expect(item.urls.map((u) => u.label)).toEqual(['Base', 'API', 'admin']);
        expect(JSON.stringify(item.urls)).not.toMatch(/pw|token=abc/);
        expect(item.facts).toEqual([{ key: 'region', value: 'eu' }, { key: 'apiKey', value: '[hidden]' }, { key: 'build', value: '[hidden]' }]);
        expect(item.protected).toBe(false);
    });

    it('jobs: a started job has no summary, a looked-up one has the first 400 characters', () => {
        expect(jobCard(job, 'review')).toMatchObject({ type: 'job', intent: 'review', job: { id: job.id, title: 'Review PR 103', state: 'RUNNING', role: 'reviewer', href: `/jobs/${job.id}`, summary: null, repository: 'N0SAFE/deployer' } });
        const lookup = jobCard(job, 'lookup', true) as { job: { summary: string } };
        expect(lookup.job.summary).toHaveLength(400);
        expect(assistantCardSchema.safeParse(jobsCard([job])).success).toBe(true);
    });

    it('knowledge snippets are cut at 220', () => {
        const card = knowledgeCard('deploy', [{ title: 't', sourceName: 'Docs', url: null, snippet: 'word '.repeat(100) }]) as { hits: Array<{ snippet: string; source: string }> };
        expect(card.hits[0]!.snippet.length).toBeLessThanOrEqual(220);
        expect(card.hits[0]!.source).toBe('Docs');
        expect(assistantCardSchema.safeParse(card).success).toBe(true);
    });

    it('saved and refused', () => {
        expect(assistantCardSchema.safeParse(savedCard('memory', 'T', 'd')).success).toBe(true);
        expect(assistantCardSchema.safeParse(refusedCard('no')).success).toBe(true);
    });

    it('cardFacts masks by key and by value', () => {
        expect(cardFacts({ password: 'x', note: 'ghp_abcdefghijklmnop', ok: 'fine' })).toEqual([{ key: 'password', value: '[hidden]' }, { key: 'note', value: '[hidden]' }, { key: 'ok', value: 'fine' }]);
    });
});

describe('trimArgs', () => {
    it('drops secret-looking keys, cuts strings, strips URL credentials', () => {
        const out = trimArgs({ query: 'q'.repeat(300), apiToken: 'a', clientSecret: 'b', password: 'c', apiKey: 'd', baseUrl: 'https://u:p@h.example.com/x', n: 3, target: { type: 'pull_request', number: 103, secretNote: 'x' }, list: [1, 2, 3, 4, 5, 6, 7] });
        expect(Object.keys(out).sort()).toEqual(['baseUrl', 'list', 'n', 'query', 'target']);
        expect((out.query as string).length).toBe(120);
        expect(out.baseUrl).not.toContain('u:p');
        expect(out.target).toEqual({ type: 'pull_request', number: 103 });
        expect(out.list).toHaveLength(5);
    });
});

describe('tool labels', () => {
    it('builds a plain sentence per tool', () => {
        expect(toolLabel('find_projects', { query: 'deployer' })).toBe('Looked up projects matching “deployer”');
        expect(toolLabel('find_projects', {})).toBe('Listed projects');
        expect(toolLabel('find_projects', { query: 'x' }, 'running')).toBe('Looking up projects matching “x”');
        expect(toolLabel('start_review', { target: { type: 'pull_request', number: 103 } })).toBe('Started a review of pull request #103');
        expect(toolLabel('start_review', { target: 'pr 103' })).toBe('Started a review of pull request #103');
        expect(toolLabel('start_test', { environment: 'staging', instruction: 'x' })).toBe('Started a test on staging');
        expect(toolLabel('search_knowledge', { query: 'deploy checklist' })).toBe('Searched the knowledge base for “deploy checklist”');
        expect(toolLabel('list_jobs', { state: 'failed' })).toBe('Listed FAILED jobs');
        expect(toolLabel('get_job', { id: 'abcdef1234567' })).toBe('Read job abcdef12');
        expect(toolLabel('remember', { title: 'Deploy rule' })).toBe('Saved a note “Deploy rule” in the shared memory');
        expect(toolLabel('whatever', {})).toBe('Ran whatever');
    });
});

describe('cards for repository insight, the platform and proposals', () => {
    const pr = { number: 12, title: 'Fix login', author: 'sam', state: 'open' as const, draft: false, updatedAt: '2026-11-12T10:00:00Z', url: 'https://u:p@github.com/o/n/pull/12', headRef: 'fix', baseRef: 'main', checks: 'success' as const, labels: ['bug'] };

    it('pull requests, one pull request, commits, releases and checks follow the contract', () => {
        expect(assistantCardSchema.safeParse(pullRequestsCard('o/n', 'all', [pr])).success).toBe(true);
        const one = pullRequestCard('o/n', { ...pr, body: 'b'.repeat(3000), additions: 3, deletions: 1, changedFiles: 2, commits: 1, headSha: null, baseSha: null, mergeable: true, reviewers: ['kim'] });
        expect(assistantCardSchema.parse(one)).toMatchObject({ type: 'pull_request', repository: 'o/n', item: { number: 12 } });
        expect((one as { body: string }).body.length).toBeLessThanOrEqual(1500);
        expect(JSON.stringify(pullRequestsCard('o/n', 'all', [pr]))).not.toContain('u:p');
        expect(assistantCardSchema.safeParse(commitsCard('o/n', 'main', [{ sha: 'abcdef1234567890', message: 'first line\nsecond', author: 'a', date: 'd', url: 'https://x' }])).success).toBe(true);
        expect((commitsCard('o/n', 'main', [{ sha: 'abcdef1234567890', message: 'first line\nsecond', author: 'a', date: 'd', url: 'https://x' }]) as { items: Array<{ message: string }> }).items[0]!.message).toBe('first line');
        expect(assistantCardSchema.safeParse(releasesCard('o/n', [{ tag: 'v1', name: 'One', date: 'd', prerelease: false, url: 'https://x' }])).success).toBe(true);
        expect(assistantCardSchema.safeParse(checksCard('o/n', { ref: 'main', state: 'failure', items: [{ name: 'ci', status: 'failure', url: null, summary: 'boom' }] })).success).toBe(true);
    });

    it('inbox, stats, test runs and proposal', () => {
        expect(assistantCardSchema.safeParse(inboxCard([{ kind: 'person', title: 't', detail: 'd', href: '/access' }])).success).toBe(true);
        const stats = statsCard('week', { started: 5, succeeded: 3, failed: 1, waiting: 1, avgSeconds: 125, busiest: { project: 'o/n', count: 4 }, pendingRequests: 2 });
        expect(assistantCardSchema.parse(stats)).toMatchObject({ type: 'stats', title: 'Last 7 days' });
        expect((stats as { items: Array<{ label: string; value: string }> }).items.find((i) => i.label === 'Average duration')!.value).toBe('2m 5s');
        expect(formatDuration(null)).toBe('n/a');
        expect(formatDuration(3700)).toBe('1h 1m');
        const runs = testRunsCard('staging', [{ jobId: 'j', environmentName: 'staging', summary: '', passed: 3, failed: 1, skipped: 0, createdAt: new Date('2026-11-12T10:00:00Z') }]);
        expect(assistantCardSchema.safeParse(runs).success).toBe(true);
        const proposal = proposalCard({ kind: 'review', title: 'Review o/n#12', summary: 's', details: [{ label: 'Repository', value: 'o/n' }] });
        expect(assistantCardSchema.parse(proposal)).toMatchObject({ type: 'proposal', status: 'pending', jobId: null, error: null });
        expect(proposalCard({ kind: 'review', title: 't', summary: 's', details: [] }, 'confirmed', { jobId: 'j1' })).toMatchObject({ status: 'confirmed', jobId: 'j1' });
    });

    it('projects never repeat the same string in label, scope and repository', () => {
        const card = projectsCard('x', [{ platform: 'github', id: 'o/n', label: 'o/n', scope: true, repository: true }, { platform: 'jira', id: 'CHK', label: 'Checkout', scope: true, repository: false }]) as { items: Array<{ label: string; scope: string | null; repository: string | null }> };
        for (const item of card.items) {
            const values = [item.label, item.scope, item.repository].filter(Boolean);
            expect(new Set(values).size).toBe(values.length);
        }
        expect(card.items[1]).toMatchObject({ label: 'Checkout', scope: 'CHK', repository: null });
    });

    it('labels for the new tools', () => {
        expect(toolLabel('list_pull_requests', { repository: 'o/n' })).toBe('Listed pull requests of o/n');
        expect(toolLabel('get_pull_request', { repository: 'o/n', number: 3 })).toBe('Read pull request #3 of o/n');
        expect(toolLabel('get_job_log', { id: 'abcdef1234567' })).toBe('Read the log of job abcdef12');
        expect(toolLabel('platform_stats', { period: 'week' })).toBe('Read the platform numbers for the week');
        expect(toolLabel('propose_action', { title: 'Review o/n#1' })).toBe('Proposed: Review o/n#1');
    });
});
