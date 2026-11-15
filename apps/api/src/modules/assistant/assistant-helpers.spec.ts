import { describe, expect, it } from 'vitest';
import {
    describeEnvironment,
    describeJob,
    environmentsForProject,
    matchProjects,
    mergeCandidates,
    normalizeQuery,
    normalizeTarget,
    parseTargetText,
    parseRepositoryRef,
    resolveProject,
    safeUrl,
    snippetAround,
    splitScopeRef,
    summarizeTool,
    targetLabel,
    toolError,
    type EnvironmentLike,
    type ProjectCandidate,
} from './assistant-helpers';

const c = (platform: string, id: string, extra: Partial<ProjectCandidate> = {}): ProjectCandidate => ({ platform, id, label: id, scope: true, repository: true, ...extra });
const projects = [c('github', 'N0SAFE/deployer'), c('github', 'N0SAFE/deployer-docs'), c('github', 'acme/portal'), c('github', 'acme/portal-api'), c('jira', 'CHK', { label: 'Checkout', repository: false }), c('github', 'acme/shop-web'), c('github', 'other/shop-web')];

describe('search snippets', () => {
    it('collapses whitespace and cuts around the first match', () => {
        expect(snippetAround('  the   checkout\n fails ', 'checkout')).toBe('the checkout fails');
        expect(snippetAround('x'.repeat(200) + 'needle' + 'y'.repeat(200), 'needle')).toMatch(/^….*needle.*…$/);
        expect(snippetAround('short', 'missing')).toBe('short');
        expect(snippetAround('', 'x')).toBe('');
    });
});

describe('project matching', () => {
    it('normalizes the words around a project name', () => {
        expect(normalizeQuery('the deployer project')).toBe('deployer');
        expect(normalizeQuery('N0SAFE/deployer')).toBe('n0safe/deployer');
        expect(normalizeQuery('https://github.com/N0SAFE/deployer/pull/103')).toBe('n0safe/deployer');
        expect(normalizeQuery('github:N0SAFE/deployer')).toBe('n0safe/deployer');
    });

    it('finds an exact owner/name first', () => {
        const found = matchProjects(projects, 'N0SAFE/deployer');
        expect(found[0]).toMatchObject({ id: 'N0SAFE/deployer', score: 100 });
    });

    it('matches the person\'s loose words', () => {
        expect(matchProjects(projects, 'the deployer project')[0]!.id).toBe('N0SAFE/deployer');
        expect(matchProjects(projects, 'portal')[0]!.id).toBe('acme/portal');
        expect(matchProjects(projects, 'checkout')[0]).toMatchObject({ id: 'CHK' });
        expect(matchProjects(projects, 'zzz')).toEqual([]);
    });

    it('lists everything for an empty query, capped', () => {
        expect(matchProjects(projects, undefined, 3)).toHaveLength(3);
        expect(matchProjects(projects, '  ', 20)).toHaveLength(projects.length);
        expect(matchProjects(projects, '  ')).toHaveLength(6);
    });

    it('resolves one clear match, and asks when it is ambiguous or unknown', () => {
        expect(resolveProject(projects, 'N0SAFE/deployer')).toMatchObject({ kind: 'one', candidate: { id: 'N0SAFE/deployer' } });
        expect(resolveProject(projects, 'portal')).toMatchObject({ kind: 'one', candidate: { id: 'acme/portal' } });
        const ambiguous = resolveProject(projects, 'shop-web');
        expect(ambiguous.kind).toBe('many');
        expect(resolveProject(projects, 'nonexistent-thing')).toEqual({ kind: 'none' });
    });

    it('shows a project known as scope and as repository once', () => {
        const merged = mergeCandidates([c('github', 'a/b', { repository: false }), c('github', 'A/B', { scope: false })]);
        expect(merged).toHaveLength(1);
        expect(merged[0]).toMatchObject({ scope: true, repository: true });
    });

    it('splits <platform>:<project>', () => {
        expect(splitScopeRef('github:N0SAFE/deployer')).toEqual({ platform: 'github', project: 'N0SAFE/deployer' });
        expect(splitScopeRef('N0SAFE/deployer')).toEqual({ platform: null, project: 'N0SAFE/deployer' });
        expect(splitScopeRef('https://x/y')).toEqual({ platform: null, project: 'https://x/y' });
    });
});

describe('targets', () => {
    it('reads "pr 103" and friends as a pull request', () => {
        for (const text of ['pr 103', 'PR #103', '#103', 'pull request 103', 'pr103', 'mr 103', 'pull-request #103']) {
            expect(parseTargetText(text), text).toEqual({ ok: true, target: { type: 'pull_request', number: 103 } });
        }
    });

    it('reads tickets, links, ranges, releases, commits and branches', () => {
        expect(parseTargetText('issue 12')).toEqual({ ok: true, target: { type: 'ticket', number: 12 } });
        expect(parseTargetText('see https://github.com/a/b/pull/3.')).toEqual({ ok: true, target: { type: 'url', url: 'https://github.com/a/b/pull/3' } });
        expect(parseTargetText('v1.2.0..v1.3.0')).toEqual({ ok: true, target: { type: 'range', base: 'v1.2.0', head: 'v1.3.0' } });
        expect(parseTargetText('release v2.0.0')).toEqual({ ok: true, target: { type: 'release', tag: 'v2.0.0' } });
        expect(parseTargetText('release v2.0.0 since v1.9.0')).toEqual({ ok: true, target: { type: 'release', tag: 'v2.0.0', previousTag: 'v1.9.0' } });
        expect(parseTargetText('abc1234, def5678')).toEqual({ ok: true, target: { type: 'commits', shas: ['abc1234', 'def5678'] } });
        expect(parseTargetText('branch feature/x')).toEqual({ ok: true, target: { type: 'repository', ref: 'feature/x', paths: [] } });
        expect(parseTargetText('task')).toEqual({ ok: true, target: { type: 'task' } });
    });

    it('says what it could not read', () => {
        expect(parseTargetText('the thing from yesterday')).toMatchObject({ ok: false, error: expect.stringContaining('pull request number') });
        expect(parseTargetText('')).toMatchObject({ ok: false });
    });

    it('normalizes the objects a model sends, whatever it calls the type', () => {
        expect(normalizeTarget({ type: 'pull_request', number: '103' })).toEqual({ ok: true, target: { type: 'pull_request', number: 103 } });
        expect(normalizeTarget({ type: 'PR', number: 7 })).toEqual({ ok: true, target: { type: 'pull_request', number: 7 } });
        expect(normalizeTarget({ number: 5 })).toEqual({ ok: true, target: { type: 'pull_request', number: 5 } });
        expect(normalizeTarget({ type: 'issue', number: 5 })).toEqual({ ok: true, target: { type: 'ticket', number: 5 } });
        expect(normalizeTarget({ type: 'pull_request', url: 'https://github.com/a/b/pull/3' })).toEqual({ ok: true, target: { type: 'url', url: 'https://github.com/a/b/pull/3' } });
        expect(normalizeTarget({ type: 'commit', sha: 'abc1234' })).toEqual({ ok: true, target: { type: 'commits', shas: ['abc1234'] } });
        expect(normalizeTarget({ type: 'branch', branch: 'main' })).toEqual({ ok: true, target: { type: 'repository', ref: 'main', paths: [] } });
        expect(normalizeTarget({ type: 'range', base: 'a', head: 'b' })).toEqual({ ok: true, target: { type: 'range', base: 'a', head: 'b' } });
        expect(normalizeTarget({ type: 'task' })).toEqual({ ok: true, target: { type: 'task' } });
        expect(normalizeTarget('pr 103')).toEqual({ ok: true, target: { type: 'pull_request', number: 103 } });
        expect(normalizeTarget(103)).toEqual({ ok: true, target: { type: 'pull_request', number: 103 } });
    });

    it('rejects what the contract would reject, with a hint', () => {
        expect(normalizeTarget({ type: 'pull_request' })).toMatchObject({ ok: false, error: expect.stringContaining('Invalid target') });
        expect(normalizeTarget({ type: 'range', base: 'a..b', head: 'c' })).toMatchObject({ ok: false });
        expect(normalizeTarget(undefined)).toMatchObject({ ok: false, error: expect.stringContaining('required') });
        expect(normalizeTarget([])).toMatchObject({ ok: false });
    });

    it('labels targets for cards', () => {
        expect(targetLabel({ type: 'pull_request', number: 103 })).toBe('pull request #103');
        expect(targetLabel({ type: 'range', base: 'a', head: 'b' })).toBe('a..b');
        expect(targetLabel({ type: 'commits', shas: ['abc1234'] })).toBe('1 commit');
    });
});

describe('environments for the assistant', () => {
    const env = (name: string, scope: string, extra: Partial<EnvironmentLike> = {}): EnvironmentLike => ({ scope, name, kind: 'staging', baseUrl: `https://${name}.example.com`, status: 'confirmed', ...extra });
    const rows = [env('shared', 'global'), env('staging', 'github:N0SAFE/deployer'), env('qa', 'repo:github:acme/portal'), env('demo', 'github:acme/shop-web', { appliesTo: ['github:acme/portal'] })];

    it('filters to what serves a project', () => {
        expect(environmentsForProject(rows, 'N0SAFE/deployer').map((r) => r.name)).toEqual(['shared', 'staging']);
        expect(environmentsForProject(rows, 'github:acme/portal').map((r) => r.name)).toEqual(['shared', 'qa', 'demo']);
        expect(environmentsForProject(rows, 'portal').map((r) => r.name)).toEqual(['shared', 'qa', 'demo']);
        expect(environmentsForProject(rows, undefined)).toHaveLength(4);
    });

    it('never shows credentials: not in urls, not in facts', () => {
        expect(safeUrl('https://user:pw@staging.example.com/x?token=abc')).toBe('https://staging.example.com/x');
        expect(safeUrl('https://staging.example.com/?page=2')).toBe('https://staging.example.com/?page=2');
        const view = describeEnvironment(env('staging', 'global', { baseUrl: 'https://admin:hunter2@staging.example.com', facts: { region: 'eu', 'api key': 'sk-123', 'login hint': 'qa@x.io', Password: 'p' } }), true);
        const text = JSON.stringify(view);
        expect(text).not.toContain('hunter2');
        expect(text).not.toContain('sk-123');
        expect(view.facts).toEqual({ region: 'eu', 'api key': '[hidden]', 'login hint': 'qa@x.io', Password: '[hidden]' });
    });

    it('production is protected by default and writes need confirmation', () => {
        expect(describeEnvironment(env('prod', 'global', { kind: 'production', allowWrites: true }))).toMatchObject({ protected: true, writesAllowed: false });
        expect(describeEnvironment(env('s', 'global', { allowWrites: true }))).toMatchObject({ protected: false, writesAllowed: true });
        expect(describeEnvironment(env('s', 'global', { allowWrites: true, status: 'proposed' }))).toMatchObject({ writesAllowed: false });
        expect(describeEnvironment(env('s', 'global', { protected: true, allowWrites: true }))).toMatchObject({ writesAllowed: false });
    });
});

describe('jobs and summaries', () => {
    it('describes a job with a link, and the summary only when detailed', () => {
        const job = { id: 'j1', state: 'SUCCEEDED', issueTitle: 'Review pull request #1', repositoryFullName: 'a/b', resultSummary: 'x'.repeat(5000), createdAt: new Date('2026-01-01T00:00:00Z') };
        expect(describeJob(job)).toMatchObject({ id: 'j1', link: '/jobs/j1', createdAt: '2026-01-01T00:00:00.000Z' });
        expect(describeJob(job)).not.toHaveProperty('resultSummary');
        expect((describeJob(job, true).resultSummary as string).length).toBe(1500);
    });

    it('summarizes a tool answer in one line', () => {
        expect(summarizeTool('\nfirst line\nsecond')).toBe('first line');
        expect(summarizeTool('x'.repeat(300))).toHaveLength(160);
    });

    it('turns validation errors into short readable text', () => {
        expect(toolError({ issues: [{ path: ['baseUrl'], message: 'an http(s) address' }] })).toBe('baseUrl: an http(s) address');
        expect(toolError(new Error('plain\nstack'))).toBe('plain');
    });
});

describe('project matching: ranking and filtering', () => {
    const many = [
        c('github', 'N0SAFE/deployer'),
        c('github', 'N0SAFE/deployer-docs'),
        c('github', 'N0SAFE/deployer-cli'),
        c('github', 'N0SAFE/website'),
        c('github', 'acme/deployer'),
        c('github', 'acme/billing'),
        c('github', 'n0safe-labs/sandbox'),
        c('github', 'zed/deploy-tools'),
        c('github', 'zed/deploy-tools-2'),
        c('github', 'zed/other'),
    ];

    it('ignores filler and requires every remaining word to match the owner or the name', () => {
        const found = matchProjects(many, 'the deployer repo of the n0safe account');
        expect(found.map((p) => p.id)).toEqual(['N0SAFE/deployer', 'N0SAFE/deployer-cli', 'N0SAFE/deployer-docs']);
        expect(matchProjects(many, 'n0safe account').every((p) => p.id.toLowerCase().includes('n0safe'))).toBe(true);
    });

    it('scores exact, whole-word and prefix matches in that order and returns at most 6', () => {
        const [exact, word, prefix] = matchProjects([c('github', 'a/deployer-docs'), c('github', 'a/deployerx'), c('github', 'a/deployer')], 'deployer');
        expect(exact!.id).toBe('a/deployer');
        expect(word!.id).toBe('a/deployer-docs');
        expect(prefix!.id).toBe('a/deployerx');
        expect(exact!.score).toBeGreaterThan(word!.score);
        expect(word!.score).toBeGreaterThan(prefix!.score);
        const lots = Array.from({ length: 20 }, (_, i) => c('github', `o/item-${i}`));
        expect(matchProjects(lots, 'item')).toHaveLength(6);
    });

    it('shows the same owner/name once even when two platforms list it as work project and as repository', () => {
        const found = matchProjects([c('github', 'N0SAFE/deployer', { repository: false }), c('github-app', 'n0safe/deployer', { scope: false })], 'deployer');
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ scope: true, repository: true });
    });

    it('resolves "the deployer repo of the n0safe account" to one, and asks (at most 5 choices) when it is ambiguous', () => {
        expect(resolveProject(many, 'the deployer repo of the n0safe account')).toMatchObject({ kind: 'one', candidate: { id: 'N0SAFE/deployer' } });
        const tie = resolveProject(many, 'deployer');
        expect(tie.kind).toBe('many');
        expect(tie.kind === 'many' && tie.candidates.length).toBeLessThanOrEqual(5);
        expect(resolveProject(many, 'nothing-here')).toEqual({ kind: 'none' });
    });

    it('reads owner/name#number, pull request links and plain words', () => {
        expect(parseRepositoryRef('N0SAFE/deployer#103')).toEqual({ query: 'N0SAFE/deployer', number: 103 });
        expect(parseRepositoryRef('https://github.com/N0SAFE/deployer/pull/103')).toEqual({ query: 'N0SAFE/deployer', number: 103 });
        expect(parseRepositoryRef('https://github.com/N0SAFE/deployer')).toEqual({ query: 'N0SAFE/deployer', number: null });
        expect(parseRepositoryRef('the deployer repo')).toEqual({ query: 'the deployer repo', number: null });
        expect(matchProjects(many, 'N0SAFE/deployer#103')[0]!.id).toBe('N0SAFE/deployer');
    });
});
