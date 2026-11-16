import { describe, expect, it } from 'vitest';
import { SharedMemoryService, GLOBAL_SCOPE, projectScope, repositoryScope } from './shared-memory.service';
import { estimateTokens } from '@/modules/prompt-preview/prompt-preview.logic';

const job = { sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', codePlugin: 'github' };

const memory = (over: Record<string, unknown>) => ({
    id: 'm',
    kind: 'fact',
    title: 'A memory',
    body: 'Something learned.',
    tags: [],
    scope: projectScope(job),
    pinned: false,
    author: 'agent',
    sourceJobId: null,
    promotedDocId: null,
    expiresAt: null,
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    ...over,
});

function setup(rows: ReturnType<typeof memory>[]) {
    const used: string[][] = [];
    const service = new SharedMemoryService({
        forScopes: async () => rows,
        bumpUses: async (ids: string[]) => {
            used.push(ids);
        },
    } as never);
    return { service, used };
}

describe('SharedMemoryService.retrieveRanked', () => {
    it('offers a pinned memory even when the ticket shares no word with it', async () => {
        const { service } = setup([memory({ id: 'pinned', title: 'Deploy steps', body: 'Run the release script.', pinned: true }), memory({ id: 'other', title: 'Lint', body: 'Use eslint.' })]);
        const result = await service.retrieveRanked(job, 'kubernetes ingress');
        expect(result.rows.map((row) => row.id)).toEqual(['pinned']);
    });

    it('prefers the repository scope over the project and the organisation when both match', async () => {
        const { service } = setup([
            memory({ id: 'global', title: 'Cache rule', body: 'cache entries expire', scope: GLOBAL_SCOPE }),
            memory({ id: 'repo', title: 'Cache rule', body: 'cache entries expire', scope: repositoryScope(job) }),
        ]);
        const result = await service.retrieveRanked(job, 'cache rule');
        expect(result.rows.map((row) => row.id)).toEqual(['repo', 'global']);
    });

    it('drops the lowest-value memories over the budget and says how many were omitted', async () => {
        const body = 'x '.repeat(200);
        const rows = Array.from({ length: 4 }, (_, index) => memory({ id: `m${index}`, title: `Cache ${index}`, body: `cache ${body}` }));
        const { service, used } = setup(rows);
        const cost = estimateTokens(`Cache 0 cache ${body}`) + 8;
        const result = await service.retrieveRanked(job, 'cache', { limit: 4, budgetTokens: cost + 1 });
        expect(result.rows).toHaveLength(1);
        expect(result.omitted).toBe(3);
        expect(result.note).toContain('3 more memories were omitted');
        expect(used[0]).toEqual(result.rows.map((row) => row.id));
    });

    it('returns nothing to say when there is no memory', async () => {
        const { service } = setup([]);
        expect(await service.retrieveRanked(job, 'anything')).toEqual({ rows: [], omitted: 0, note: '' });
    });
});
