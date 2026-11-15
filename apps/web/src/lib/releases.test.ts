import { describe, expect, it } from 'vitest';
import {
    adviseSemver,
    assessRolloutRisk,
    buildChangelog,
    checklistMarkdown,
    clusterIncidents,
    dependencyUpgradesFromCommits,
    groupReleaseTrains,
    parseConventionalCommit,
    postmortemDraft,
    promotionBoard,
    readReleaseDrafts,
    releaseRunbook,
    simulateRollout,
    stagesForJob,
    updateDraft,
    versionFromJob,
    writeReleaseDrafts,
    RELEASE_DRAFTS_KEY,
    type ReleaseCommit,
    type ReleaseJob,
} from './releases';

const job = (input: Partial<ReleaseJob> & Pick<ReleaseJob, 'id' | 'state'>): ReleaseJob => ({
    role: 'issue_solver',
    trigger: 'manual',
    repositoryFullName: 'acme/api',
    sourceRef: '#1',
    issueNumber: 1,
    issueTitle: 'Ship it',
    baseRef: 'main',
    branchName: 'agent/ship-it',
    pullRequestUrl: null,
    agentModel: 'model-a',
    failureKind: null,
    failureMessage: null,
    createdAt: '2026-01-10T08:00:00.000Z',
    startedAt: '2026-01-10T08:01:00.000Z',
    finishedAt: '2026-01-10T08:10:00.000Z',
    durationMs: 9 * 60 * 1000,
    ...input,
});

const commit = (input: Partial<ReleaseCommit> & Pick<ReleaseCommit, 'sha' | 'message'>): ReleaseCommit => ({
    author: 'Ada',
    date: '2026-01-10T09:00:00.000Z',
    url: `https://example.test/commit/${input.sha}`,
    repository: 'acme/api',
    ...input,
});

describe('version labels and release trains', () => {
    it('reads a version from the branch first, then title, then base', () => {
        expect(versionFromJob({ branchName: 'release/1.4.0', issueTitle: 'Release v1.3.0', baseRef: 'v1.2.0' })).toEqual({ version: '1.4.0', source: 'branch' });
        expect(versionFromJob({ branchName: null, issueTitle: 'Release v1.3.0', baseRef: 'v1.2.0' })).toEqual({ version: '1.3.0', source: 'title' });
        expect(versionFromJob({ branchName: null, issueTitle: null, baseRef: 'release/v1.2.0' })).toEqual({ version: '1.2.0', source: 'base' });
        expect(versionFromJob({ branchName: 'feature/login', issueTitle: 'Add login', baseRef: 'main' }).version).toBeNull();
        expect(versionFromJob({ branchName: 'agent/fix-2026.11.14', issueTitle: 'Fix a date', baseRef: 'main' }).version).toBeNull();
    });

    it('groups by repository and version, keeping failed evidence in the gate', () => {
        const trains = groupReleaseTrains([
            job({ id: 'b', state: 'SUCCEEDED', branchName: 'release/1.4.0', issueTitle: 'Build the API', pullRequestUrl: 'https://example.test/pr/1' }),
            job({ id: 't', state: 'FAILED', role: 'qa_tester', issueTitle: 'Test release 1.4.0', failureKind: 'timeout' }),
            job({ id: 'r', state: 'SUCCEEDED', role: 'code_reviewer', issueTitle: 'Review release 1.4.0' }),
            job({ id: 'u', state: 'SUCCEEDED', repositoryFullName: 'acme/web', branchName: null, issueTitle: 'Add a page' }),
        ]);
        expect(trains).toHaveLength(2);
        const api = trains.find((train) => train.repository === 'acme/api');
        expect(api).toMatchObject({ label: 'v1.4.0', version: '1.4.0' });
        expect(api?.stages.find((stage) => stage.stage === 'test')).toMatchObject({ status: 'failed', failed: 1 });
        expect(api?.readiness.verdict).toBe('blocked');
        expect(api?.readiness.blockers).toContain('test');
        const web = trains.find((train) => train.repository === 'acme/web');
        expect(web).toMatchObject({ label: 'Unversioned', version: null });
    });

    it('does not mix unversioned work into a repository that has a versioned train', () => {
        const trains = groupReleaseTrains([
            job({ id: 'v', state: 'SUCCEEDED', branchName: 'release/1.0.0' }),
            job({ id: 'u', state: 'SUCCEEDED', branchName: 'agent/loose', issueTitle: 'Loose work' }),
        ]);
        expect(trains).toHaveLength(1);
        expect(trains[0].jobs.map((entry) => entry.id)).toEqual(['v']);
    });

    it('assigns a solved issue to build and publish, and a reviewer to review only', () => {
        expect(stagesForJob({ role: 'issue_solver', trigger: 'manual', issueTitle: 'Build', sourceRef: '#1', pullRequestUrl: 'https://example.test/pr/1', state: 'SUCCEEDED' })).toEqual(['build', 'publish']);
        expect(stagesForJob({ role: 'code_reviewer', trigger: 'pull_request', issueTitle: 'Review PR', sourceRef: '#1', pullRequestUrl: 'https://example.test/pr/1', state: 'SUCCEEDED' })).toEqual(['review']);
        expect(stagesForJob({ role: 'qa_tester', trigger: 'manual', issueTitle: 'Test checkout', sourceRef: '#1', pullRequestUrl: null, state: 'RUNNING' })).toEqual(['test']);
        expect(stagesForJob({ role: 'investigator', trigger: 'manual', issueTitle: 'Security audit', sourceRef: '#1', pullRequestUrl: null, state: 'SUCCEEDED' })).toEqual(['security']);
    });
});

describe('changelog', () => {
    it('parses conventional commits, including breaking changes', () => {
        expect(parseConventionalCommit('feat(api)!: remove v1')).toMatchObject({ kind: 'feat', scope: 'api', title: 'remove v1', breaking: true });
        expect(parseConventionalCommit('fix: keep sessions\n\nBREAKING CHANGE: cookies changed')).toMatchObject({ kind: 'fix', breaking: true });
        expect(parseConventionalCommit('Ship the thing')).toMatchObject({ kind: 'other', breaking: false });
    });

    it('merges jobs and commits, deduplicates, and writes breaking changes first', () => {
        const changelog = buildChangelog({
            version: '1.4.0',
            repository: 'acme/api',
            generatedAt: '2026-01-11T00:00:00.000Z',
            jobs: [
                job({ id: 'a', state: 'SUCCEEDED', issueTitle: 'Fix login timeout' }),
                job({ id: 'b', state: 'SUCCEEDED', issueTitle: 'Add audit log' }),
                job({ id: 'c', state: 'FAILED', issueTitle: 'Broken thing' }),
            ],
            commits: [
                commit({ sha: 'aaaaaaa111', message: 'fix: login timeout' }),
                commit({ sha: 'bbbbbbb222', message: 'feat(api)!: new auth header' }),
            ],
        });
        expect(changelog.entries).toHaveLength(3);
        expect(changelog.breaking.map((entry) => entry.title)).toEqual(['new auth header']);
        expect(changelog.markdown.indexOf('## Breaking changes')).toBeLessThan(changelog.markdown.indexOf('## Features'));
        expect(changelog.markdown).toContain('v1.4.0');
        expect(changelog.markdown).toContain('https://example.test/commit/aaaaaaa111');
        expect(buildChangelog({ version: 'v2.0.0', repository: 'acme/api', jobs: [], commits: [] }).markdown).toContain('# v2.0.0');
        expect(changelog.counts.fix).toBe(1);
        expect(changelog.jobCount).toBe(2);
    });

    it('says so when there is nothing to report', () => {
        const changelog = buildChangelog({ version: null, repository: 'acme/api', jobs: [], commits: [] });
        expect(changelog.entries).toEqual([]);
        expect(changelog.markdown).toContain('No changes recorded');
    });
});

describe('semver advice', () => {
    it('recommends a major bump for a 1.x breaking change, minor under 0.x', () => {
        expect(adviseSemver({ current: '1.4.0', changes: [{ kind: 'feat', breaking: true }] })).toMatchObject({ valid: true, bump: 'major', recommended: '2.0.0' });
        expect(adviseSemver({ current: '0.4.0', changes: [{ kind: 'feat', breaking: true }] })).toMatchObject({ bump: 'minor', recommended: '0.5.0' });
    });

    it('bumps minor for features and patch for fixes, keeping a v prefix', () => {
        expect(adviseSemver({ current: '1.4.0', changes: [{ kind: 'feat' }] })).toMatchObject({ bump: 'minor', recommended: '1.5.0' });
        expect(adviseSemver({ current: 'v1.4.0', changes: [{ kind: 'fix' }] })).toMatchObject({ bump: 'patch', recommended: 'v1.4.1' });
        expect(adviseSemver({ current: '1.4.0', changes: [{ kind: 'docs' }] })).toMatchObject({ bump: 'patch', recommended: '1.4.1' });
        expect(adviseSemver({ current: '1.4.0', changes: [] })).toMatchObject({ bump: 'none', recommended: '1.4.0' });
        expect(adviseSemver({ current: 'latest', changes: [] })).toMatchObject({ valid: false });
    });
});

describe('rollout simulation', () => {
    it('uses more, longer canary steps as risk rises', () => {
        const low = simulateRollout({ version: '1.4.0', users: 1000, signals: { failingJobs: 0, timedOutJobs: 0, securityEntries: 0, breakingChanges: 0 } });
        const high = simulateRollout({ version: '1.4.0', users: 1000, signals: { failingJobs: 4, timedOutJobs: 2, securityEntries: 2, breakingChanges: 1, hasMigrations: true } });
        expect(low.risk.level).toBe('low');
        expect(high.risk.level).toBe('high');
        expect(low.steps).toHaveLength(4);
        expect(high.steps).toHaveLength(7);
        expect(high.steps.at(-1)?.percent).toBe(100);
        expect(high.steps[0].exposedUsers).toBe(10);
        expect(high.approvalRequired).toBe(true);
        expect(high.note).toContain('does not deploy');
    });

    it('explains the factors behind a risk score', () => {
        const risk = assessRolloutRisk({ failingJobs: 1, timedOutJobs: 0, securityEntries: 1, breakingChanges: 0 });
        expect(risk.score).toBeGreaterThanOrEqual(5);
        expect(risk.reasons.join(' ')).toContain('security');
    });
});

describe('incidents', () => {
    it('clusters failures and builds an ordered timeline', () => {
        const incidents = clusterIncidents([
            job({ id: 'a', state: 'FAILED', failureKind: 'timeout', finishedAt: '2026-01-10T10:00:00.000Z', sourceRef: '#10' }),
            job({ id: 'b', state: 'TIMED_OUT', failureKind: 'timeout', finishedAt: '2026-01-10T09:00:00.000Z', sourceRef: '#9' }),
            job({ id: 'c', state: 'FAILED', failureKind: 'agent_failure', repositoryFullName: 'acme/web' }),
            job({ id: 'd', state: 'SUCCEEDED' }),
        ]);
        expect(incidents).toHaveLength(2);
        expect(incidents[0]).toMatchObject({ failureKind: 'timeout', count: 2, severity: 'medium' });
        expect(incidents[0].timeline.map((event) => event.ref)).toEqual(['#9', '#10']);
        const draft = postmortemDraft(incidents[0], '2026-01-11T00:00:00.000Z');
        expect(draft).toContain('Incident draft');
        expect(draft).toContain('## Timeline');
        expect(draft).toContain('Action items');
    });
});

describe('promotion board and runbook', () => {
    const train = groupReleaseTrains([
        job({ id: 'b', state: 'SUCCEEDED', branchName: 'release/1.0.0', pullRequestUrl: 'https://example.test/pr/1' }),
        job({ id: 't', state: 'SUCCEEDED', role: 'qa_tester', issueTitle: 'Test v1.0.0' }),
    ])[0];

    it('only reports evidence and never claims a deployment', () => {
        const board = promotionBoard(train);
        expect(board.map((column) => column.environment)).toEqual(['dev', 'staging', 'production']);
        expect(board[0].status).toBe('ready');
        expect(board[1].approvals.map((approval) => approval.role)).toContain('qa');
        expect(board[2].status).toBe('not-connected');
        expect(board[2].evidence).toContain('not connected');
    });

    it('writes a copyable checklist with checked state', () => {
        const plan = simulateRollout({ version: '1.0.0', signals: { failingJobs: 0, timedOutJobs: 0, securityEntries: 0, breakingChanges: 0 } });
        const groups = releaseRunbook(train, plan);
        const markdown = checklistMarkdown('Release v1.0.0', groups, { owner: true, 'canary-5': true });
        expect(markdown).toContain('- [x] Name the release owner');
        expect(markdown).toContain('- [x] Reach 5%');
        expect(markdown).toContain('- [ ] Health checks are green');
    });
});

describe('dependency queue', () => {
    it('extracts only explicit bump commits and reports the bump size', () => {
        const upgrades = dependencyUpgradesFromCommits([
            commit({ sha: 'aaaaaaaa', message: 'chore(deps): bump lodash from 4.17.20 to 5.0.0' }),
            commit({ sha: 'bbbbbbbb', message: 'fix: unrelated' }),
        ]);
        expect(upgrades).toEqual([{ packageName: 'lodash', from: '4.17.20', to: '5.0.0', bump: 'major', repository: 'acme/api', url: 'https://example.test/commit/aaaaaaaa', sha: 'aaaaaaa' }]);
    });
});

describe('local drafts', () => {
    it('round-trips drafts and ignores bad stored JSON', () => {
        const store = new Map<string, string>();
        const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
        const next = updateDraft({}, 'acme/api\u00001.0.0', { version: '1.0.0', notes: 'Ready.' }, '2026-01-11T00:00:00.000Z');
        expect(writeReleaseDrafts(storage, next)).toBe(true);
        expect(store.has(RELEASE_DRAFTS_KEY)).toBe(true);
        expect(readReleaseDrafts(storage)['acme/api\u00001.0.0']).toMatchObject({ version: '1.0.0', notes: 'Ready.' });
        store.set(RELEASE_DRAFTS_KEY, '{not json');
        expect(readReleaseDrafts(storage)).toEqual({});
    });
});
