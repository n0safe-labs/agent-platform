import { describe, expect, it } from 'vitest';
import { rank, tokens } from './retrieval';

const doc = (id: string, title: string, body: string, extra: Partial<Parameters<typeof rank>[1][number]> = {}) => ({ id, title, body, ...extra });
const NOW = Date.parse('2026-11-12T00:00:00Z');

describe('tokens', () => {
    it('lower-cases, drops stop words and stems plurals', () => {
        expect(tokens('The Payments and the Queries, using ES modules')).toEqual(['payment', 'query', 'es', 'module']);
        expect(tokens(null)).toEqual([]);
        expect(tokens('class access')).toEqual(['class', 'access']); // "ss" is not a plural
    });
});

describe('rank', () => {
    const docs = [
        doc('pay', 'Payment retries', 'Retry failed payments with exponential backoff; never retry a captured charge.', { tags: ['payments', 'billing'] }),
        doc('lint', 'Lint config', 'The repository uses eslint flat config; run bun run lint before pushing.'),
        doc('db', 'Database migrations', 'Migrations are generated with drizzle-kit and applied with bun run db:migrate.', { tags: ['database'] }),
    ];

    it('finds the memory that answers the question, best first', () => {
        const found = rank('retry the failed payment charge', docs, { now: NOW });
        expect(found[0].doc.id).toBe('pay');
        expect(rank('how do I run a database migration', docs, { now: NOW })[0].doc.id).toBe('db');
    });

    it('never returns a document that shares no word with the query', () => {
        expect(rank('kubernetes ingress', docs, { now: NOW })).toEqual([]);
        expect(rank('', docs)).toEqual([]);
        expect(rank('anything', [])).toEqual([]);
    });

    it('counts a title or tag hit more than a mention in the body', () => {
        const mix = [doc('body', 'Notes', 'Something about caching somewhere in the middle of a long body of text.'), doc('title', 'Caching', 'Short.')];
        expect(rank('caching', mix, { now: NOW })[0].doc.id).toBe('title');
        const tagged = [doc('plain', 'A', 'throttling aa bb'), doc('tag', 'B', 'aa bb', { tags: ['throttling'] })];
        expect(rank('throttling', tagged, { now: NOW }).map((entry) => entry.doc.id)).toEqual(['tag', 'plain']);
    });

    it('prefers a pinned memory and a newer one when the match is equal', () => {
        const same = [doc('old', 'Cache rule', 'cache entries expire', { at: '2025-01-01' }), doc('new', 'Cache rule', 'cache entries expire', { at: '2026-11-01' })];
        expect(rank('cache rule', same, { now: NOW })[0].doc.id).toBe('new');
        const pinned = [doc('a', 'Cache rule', 'cache entries expire'), doc('b', 'Cache rule', 'cache entries expire', { boost: 2 })];
        expect(rank('cache rule', pinned, { now: NOW })[0].doc.id).toBe('b');
    });

    it('honours the limit', () => {
        const many = Array.from({ length: 10 }, (_, index) => doc(`d${index}`, 'Cache', `cache ${index}`));
        expect(rank('cache', many, { limit: 3, now: NOW })).toHaveLength(3);
    });
});
