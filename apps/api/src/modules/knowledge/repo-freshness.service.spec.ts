import { describe, expect, it, vi } from 'vitest';
import { compareFreshness, LEARNED_REVISION_KEY, RepoFreshnessService } from './repo-freshness.service';

const noteSource = (config: Record<string, string | number | boolean | string[]> = {}) => ({ id: 'src-notes', name: 'Project notes', scope: 'github:acme/app', kind: 'text', plugin: null, config });

function build(over: { config?: Record<string, string | number | boolean | string[]>; commits?: string[] | null } = {}) {
    const source = noteSource(over.config);
    const repo = {
        findSourceByName: vi.fn(async () => source),
        updateSource: vi.fn(async (_id: string, patch: { config: Record<string, string | number | boolean | string[]> }) => ({ ...source, ...patch })),
    };
    const knowledge = { ensureProjectNotes: vi.fn(async () => source) };
    const listCommits = vi.fn(async () => (over.commits ?? ['head1', 'head2', 'head3']).map((sha) => ({ sha, message: sha, author: 'a', date: '2026-01-01', url: 'u' })));
    const registry = { codeHost: vi.fn(async () => ({ facet: { gateway: { insight: { listCommits } } } })) };
    const moduleRef = { get: vi.fn() };
    const service = new RepoFreshnessService(repo as never, knowledge as never, registry as never, moduleRef as never);
    return { service, repo, knowledge, registry, listCommits };
}

const learnedConfig = (repository: string, sha: string | null, at = '2026-01-01T00:00:00.000Z') => ({
    [LEARNED_REVISION_KEY]: JSON.stringify({ repository, sha, at }),
});

describe('compareFreshness', () => {
    it('is fresh when the learned sha is HEAD', () => {
        expect(compareFreshness('head1', ['head1', 'head2'])).toEqual({ status: 'fresh', commitsBehind: 0 });
    });

    it('counts the commits behind when the learned sha is in the window', () => {
        expect(compareFreshness('head3', ['head1', 'head2', 'head3'])).toEqual({ status: 'stale', commitsBehind: 2 });
        expect(compareFreshness('HEAD3', ['head1', 'head2', 'head3'])).toEqual({ status: 'stale', commitsBehind: 2 });
    });

    it('is stale with an unknown count beyond the bounded window', () => {
        expect(compareFreshness('old', ['head1', 'head2'])).toEqual({ status: 'stale', commitsBehind: null });
    });

    it('is unknown when the learned sha or HEAD is missing', () => {
        expect(compareFreshness(null, ['head1'])).toEqual({ status: 'unknown', commitsBehind: null });
        expect(compareFreshness('head1', null)).toEqual({ status: 'unknown', commitsBehind: null });
        expect(compareFreshness('head1', [])).toEqual({ status: 'unknown', commitsBehind: null });
    });
});

describe('RepoFreshnessService', () => {
    it('records the repository HEAD and the time it was learned', async () => {
        const { service, repo } = build();
        await service.recordLearned({ project: 'github:acme/app', repository: 'acme/app', codePlugin: 'github', now: new Date('2026-02-01T10:00:00.000Z') });
        const patch = repo.updateSource.mock.calls[0]?.[1];
        expect(JSON.parse(String(patch?.config[LEARNED_REVISION_KEY]))).toEqual({ repository: 'acme/app', sha: 'head1', at: '2026-02-01T10:00:00.000Z' });
    });

    it('ignores a revision recorded for another repository', async () => {
        const { service } = build({ config: learnedConfig('acme/other', 'head1') });
        expect(await service.learned('github:acme/app', 'acme/app')).toBeNull();
    });

    it('reports stale with the commits behind', async () => {
        const { service } = build({ config: learnedConfig('acme/app', 'head2') });
        const view = await service.freshness({ project: 'github:acme/app', repository: 'acme/app', codePlugin: 'github' });
        expect(view).toMatchObject({ status: 'stale', commitsBehind: 1, learnedSha: 'head2', headSha: 'head1', learnedAt: '2026-01-01T00:00:00.000Z' });
    });

    it('reports unknown when nothing was learned yet', async () => {
        const { service } = build();
        expect(await service.freshness({ project: 'github:acme/app', repository: 'acme/app', codePlugin: 'github' })).toMatchObject({ status: 'unknown', learnedSha: null, headSha: 'head1' });
    });
});
