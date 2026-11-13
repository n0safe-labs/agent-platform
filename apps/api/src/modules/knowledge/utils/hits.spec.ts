import { describe, expect, it } from 'vitest';
import { makeSnippet, mergeHits, type KnowledgeHitView } from './hits';

const hit = (uri: string, score: number, extra: Partial<KnowledgeHitView> = {}): KnowledgeHitView => ({ sourceId: 's', sourceName: 'S', uri, title: uri, url: null, snippet: '', score, ...extra });

describe('mergeHits', () => {
    it('scales every source to its own best hit so scores of different kinds mix fairly', () => {
        const merged = mergeHits([[hit('a', 20), hit('b', 10)], [hit('c', 0.9), hit('d', 0.1)]], 10);
        expect(merged.map((h) => h.uri)).toEqual(['a', 'c', 'b', 'd']);
        expect(merged[0].score).toBe(1);
    });
    it('de-duplicates by uri keeping the better hit, and honours the limit', () => {
        const merged = mergeHits([[hit('x', 5, { sourceName: 'one' }), hit('y', 4)], [hit('x', 3, { sourceName: 'two' }), hit('z', 3)]], 2);
        expect(merged.map((h) => h.uri)).toEqual(['x', 'z']);
        expect(merged[0].sourceName).toBe('one');
    });
    it('keeps the source order when nothing has a score', () => {
        const merged = mergeHits([[hit('p', 0), hit('q', 0)]], 5);
        expect(merged.map((h) => h.uri)).toEqual(['p', 'q']);
    });
    it('returns nothing for nothing', () => {
        expect(mergeHits([], 5)).toEqual([]);
        expect(mergeHits([[]], 5)).toEqual([]);
    });
});

describe('makeSnippet', () => {
    it('returns short text whole', () => {
        expect(makeSnippet('  a   b\nc ', 'b')).toBe('a b c');
    });
    it('centres on the first matching word and stays within 400 characters', () => {
        const text = `${'filler words here '.repeat(80)}the rollback procedure is documented ${'more filler '.repeat(80)}`;
        const snippet = makeSnippet(text, 'rollback');
        expect(snippet.length).toBeLessThanOrEqual(400);
        expect(snippet).toContain('rollback');
        expect(snippet.startsWith('…')).toBe(true);
        expect(snippet.endsWith('…')).toBe(true);
    });
    it('starts at the beginning when the match is early', () => {
        const snippet = makeSnippet(`deploy ${'x '.repeat(500)}`, 'deploy');
        expect(snippet.startsWith('deploy')).toBe(true);
        expect(snippet.length).toBeLessThanOrEqual(400);
    });
});
