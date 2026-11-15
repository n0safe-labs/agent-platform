import { describe, expect, it } from 'vitest';
import { groupSearchHits, totalHits } from './search.group';
import type { SearchHit } from './search.types';

const hit = (id: string, kind: SearchHit['kind'], updatedAt: string | null, title = id): SearchHit => ({
    id,
    kind,
    title,
    snippet: '',
    link: `/${id}`,
    updatedAt,
});

describe('groupSearchHits', () => {
    it('puts each hit under its kind and reports a total per group', () => {
        const groups = groupSearchHits(
            [hit('a', 'job', '2026-01-03T00:00:00.000Z'), hit('b', 'workflow', '2026-01-02T00:00:00.000Z'), hit('c', 'note', '2026-01-01T00:00:00.000Z')],
            5,
        );
        expect(groups.jobs.items.map((entry) => entry.id)).toEqual(['a']);
        expect(groups.workflows.items.map((entry) => entry.id)).toEqual(['b']);
        expect(groups.notes.items.map((entry) => entry.id)).toEqual(['c']);
        expect(totalHits(groups)).toBe(3);
    });

    it('keeps the newest first and drops duplicates', () => {
        const groups = groupSearchHits(
            [hit('old', 'job', '2026-01-01T00:00:00.000Z'), hit('new', 'job', '2026-01-05T00:00:00.000Z'), hit('new', 'job', '2026-01-05T00:00:00.000Z')],
            5,
        );
        expect(groups.jobs.items.map((entry) => entry.id)).toEqual(['new', 'old']);
        expect(groups.jobs.total).toBe(2);
    });

    it('caps the visible items but keeps the real total', () => {
        const groups = groupSearchHits([hit('a', 'note', '2026-01-01T00:00:00.000Z'), hit('b', 'note', '2026-01-02T00:00:00.000Z'), hit('c', 'note', null)], 2);
        expect(groups.notes.items).toHaveLength(2);
        expect(groups.notes.items.map((entry) => entry.id)).toEqual(['b', 'a']);
        expect(groups.notes.total).toBe(3);
    });
});
