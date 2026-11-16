import { describe, expect, it } from 'vitest';
import { SharedMemoryService, findCleanup, findConflicts, memoriesToCsv, projectScope } from './shared-memory.service';
import { feedbackBoost, memoryMeta, userTags, withMemoryMeta } from '../repositories/agent-memories.repository';

const job = { sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', codePlugin: 'github' };
const DAY = 86_400_000;
const now = new Date('2026-11-16T00:00:00Z').getTime();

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
    uses: 0,
    expiresAt: null,
    updatedAt: new Date(now),
    createdAt: new Date(now),
    ...over,
});

function setup(rows: ReturnType<typeof memory>[]) {
    const service = new SharedMemoryService({ forScopes: async () => rows, bumpUses: async () => undefined } as never);
    return { service };
}

describe('feedback in the ranking', () => {
    it('offers the helpful memory before the harmful one that matches the ticket equally well', async () => {
        const { service } = setup([
            memory({ id: 'bad', title: 'Cache rule', body: 'cache entries expire', tags: ['@fb:harmful:4'] }),
            memory({ id: 'good', title: 'Cache rule', body: 'cache entries expire', tags: ['@fb:helpful:4'] }),
        ]);
        const result = await service.retrieveRanked(job, 'cache rule');
        expect(result.rows.map((row) => row.id)).toEqual(['good', 'bad']);
    });

    it('keeps the nudge light: a strong lexical match still beats a voted one with no shared word', async () => {
        const { service } = setup([
            memory({ id: 'voted', title: 'Release steps', body: 'run the script', tags: ['@fb:helpful:9'] }),
            memory({ id: 'match', title: 'Cache rule', body: 'cache entries expire', tags: ['@fb:harmful:9'] }),
        ]);
        const result = await service.retrieveRanked(job, 'cache rule');
        expect(result.rows.map((row) => row.id)).toEqual(['match']);
    });

    it('reads the vote counts out of the tags and writes them back without losing the archival flag', () => {
        expect(memoryMeta(['cache', '@fb:helpful:3', '@fb:harmful:1', '@archived'])).toMatchObject({ helpful: 3, harmful: 1, archived: true });
        expect(userTags(['cache', '@fb:helpful:3', '@archived'])).toEqual(['cache']);
        expect(withMemoryMeta(['cache'], { helpful: 3, harmful: 1, archived: true })).toEqual(['cache', '@archived', '@fb:helpful:3', '@fb:harmful:1']);
        expect(feedbackBoost(['@fb:helpful:3', '@fb:harmful:1'])).toBeCloseTo(1.1);
        expect(feedbackBoost(['@fb:harmful:9'])).toBe(0.85);
    });
});

describe('conflict pairs', () => {
    it('flags two rewritten copies as a duplicate and suggests the merged text', () => {
        const pairs = findConflicts([
            memory({ id: 'a', title: 'Use tabs in Go files', body: 'Gofmt uses tabs; never reindent with spaces.' }),
            memory({ id: 'b', title: 'Use tabs in Go files', body: 'Gofmt uses tabs; never reindent with spaces.' }),
        ]);
        expect(pairs).toHaveLength(1);
        expect(pairs[0]).toMatchObject({ aId: 'a', bId: 'b', kind: 'duplicate', score: 1 });
        expect(pairs[0]!.suggestedMerge.body).toContain('Gofmt uses tabs');
    });

    it('flags opposing instructions about the same thing as a contradiction', () => {
        const pairs = findConflicts([
            memory({ id: 'a', title: 'Cache invalidation', body: 'Always purge the cache after a deploy.' }),
            memory({ id: 'b', title: 'Cache invalidation', body: 'Never purge the cache after a deploy: it warms itself.' }),
        ]);
        expect(pairs).toHaveLength(1);
        expect(pairs[0]).toMatchObject({ kind: 'contradiction' });
        expect(pairs[0]!.reason).toContain('always');
        expect(pairs[0]!.reason).toContain('never');
    });

    it('never pairs memories from different scopes', () => {
        const pairs = findConflicts([
            memory({ id: 'a', title: 'Use tabs', body: 'Always use tabs, never spaces.' }),
            memory({ id: 'b', title: 'Use tabs', body: 'Always use tabs, never spaces.', scope: 'global' }),
        ]);
        expect(pairs).toEqual([]);
    });

    it('leaves unrelated memories alone', () => {
        expect(findConflicts([memory({ id: 'a', title: 'Migrations', body: 'drizzle generate before deploy' }), memory({ id: 'b', title: 'Logging', body: 'structured json only' })])).toEqual([]);
    });
});

describe('cleanup selection', () => {
    it('picks the weaker copy of a duplicate pair', () => {
        const candidates = findCleanup([
            memory({ id: 'kept', title: 'Deploy steps', body: 'run the release script', uses: 4 }),
            memory({ id: 'drop', title: 'Deploy steps', body: 'run the release script', uses: 0 }),
        ], now);
        expect(candidates.map((candidate) => candidate.id)).toEqual(['drop']);
        expect(candidates[0]!.reasons).toContain('duplicate');
    });

    it('picks memories unused for more than 90 days', () => {
        const candidates = findCleanup([
            memory({ id: 'stale', title: 'Old trap', body: 'Slow CI on Mondays.', updatedAt: new Date(now - 120 * DAY) }),
            memory({ id: 'fresh', title: 'New trap', body: 'Slow CI on Fridays.', updatedAt: new Date(now - 10 * DAY) }),
            memory({ id: 'used', title: 'Used trap', body: 'Slow CI on Tuesdays.', uses: 2, updatedAt: new Date(now - 120 * DAY) }),
        ], now);
        expect(candidates.map((candidate) => candidate.id)).toEqual(['stale']);
        expect(candidates[0]!.reasons).toEqual(['stale']);
    });

    it('picks memories people voted harmful', () => {
        const candidates = findCleanup([memory({ id: 'bad', title: 'Wrong rule', body: 'use spaces everywhere', uses: 3, tags: ['@fb:harmful:2', '@fb:helpful:0'] })], now);
        expect(candidates.map((candidate) => candidate.id)).toEqual(['bad']);
        expect(candidates[0]!.reasons).toEqual(['low-value']);
    });

    it('reports the counts by reason', async () => {
        const rows = [
            memory({ id: 'stale', title: 'Old', body: 'x y z', updatedAt: new Date(now - 120 * DAY) }),
            memory({ id: 'bad', title: 'Wrong', body: 'a b c', tags: ['@fb:harmful:2'] }),
        ];
        const service = new SharedMemoryService({ list: async () => rows } as never);
        const result = await service.cleanup(now);
        expect(result.counts).toEqual({ duplicate: 0, stale: 1, 'low-value': 1, total: 2 });
    });
});

describe('CSV export', () => {
    it('quotes commas, quotes and newlines and hides the reserved tags', () => {
        const csv = memoriesToCsv([memory({ id: 'x', title: 'A, "quoted" title', body: 'line one\nline two', tags: ['cache', '@fb:helpful:2'] })]);
        const [header, line] = csv.split('\n');
        expect(header).toBe('id,scope,kind,title,body,tags,author,uses,helpful,harmful,archived,pinned,source_job_id,created_at,updated_at,expires_at');
        expect(csv).toContain('"A, ""quoted"" title"');
        expect(line).toContain('x,');
        expect(csv).toContain(',cache,');
        expect(csv).not.toContain('@fb');
    });
});
