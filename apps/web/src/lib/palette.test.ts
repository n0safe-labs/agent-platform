import { describe, expect, it } from 'vitest';
import { rankPalette, scoreCandidate } from './palette';
import type { PaletteCandidate } from './palette';

const entry = (overrides: Partial<PaletteCandidate> = {}): PaletteCandidate => ({
    id: 'acme/shop',
    label: 'acme/shop',
    group: 'Projects',
    keywords: ['github', 'repository'],
    hint: 'GitHub',
    updatedAt: null,
    ...overrides,
});

const candidates = [
    entry({ id: 'job-1', label: 'Fix checkout crash', group: 'Jobs', hint: 'acme/shop', keywords: ['acme/shop#7'], updatedAt: '2026-06-01T10:00:00.000Z' }),
    entry({ id: 'job-2', label: 'Checkout retries', group: 'Jobs', hint: 'acme/payments', updatedAt: '2026-06-02T10:00:00.000Z' }),
    entry({ id: 'repo-1', label: 'acme/shop', group: 'Projects', keywords: ['checkout', 'github'] }),
    entry({ id: 'playbook-1', label: 'Security review', group: 'Harnesses', keywords: ['review', 'pull request'] }),
];

describe('palette scoring', () => {
    it('ranks an exact label above a prefix, a word start, a substring and a keyword', () => {
        const exact = entry({ label: 'shop' });
        const prefix = entry({ label: 'shopping cart' });
        const word = entry({ label: 'Corner shop' });
        const substring = entry({ label: 'workshop' });
        const keyword = entry({ label: 'Warehouse', keywords: ['shop'] });
        expect(scoreCandidate(exact, 'shop')).toBeGreaterThan(scoreCandidate(prefix, 'shop'));
        expect(scoreCandidate(prefix, 'shop')).toBeGreaterThan(scoreCandidate(word, 'shop'));
        expect(scoreCandidate(word, 'shop')).toBeGreaterThan(scoreCandidate(substring, 'shop'));
        expect(scoreCandidate(substring, 'shop')).toBeGreaterThan(scoreCandidate(keyword, 'shop'));
    });

    it('needs every word, in any order', () => {
        expect(scoreCandidate(entry({ label: 'Checkout retries' }), 'retries checkout')).toBeGreaterThan(0);
        expect(scoreCandidate(entry({ label: 'Checkout retries' }), 'checkout deploy')).toBe(0);
    });

    it('matches hint text as the weakest signal', () => {
        expect(scoreCandidate(entry({ label: 'Fix crash', hint: 'acme/shop' }), 'shop')).toBe(60);
        expect(scoreCandidate(entry({ label: 'Fix crash' }), 'shop')).toBe(0);
    });
});

describe('palette ranking', () => {
    it('puts the best match first', () => {
        expect(rankPalette(candidates, 'acme/shop').map((entry) => entry.id)[0]).toBe('repo-1');
    });

    it('matches keywords, not only labels', () => {
        expect(rankPalette(candidates, 'security').map((entry) => entry.id)).toEqual(['playbook-1']);
    });

    it('is case-insensitive and ignores punctuation', () => {
        expect(rankPalette(candidates, 'CHECKOUT').map((entry) => entry.id)).toEqual(['job-2', 'job-1', 'repo-1']);
    });

    it('breaks ties by recency, then label', () => {
        const ranked = rankPalette([entry({ id: 'old', updatedAt: '2026-06-01T00:00:00.000Z' }), entry({ id: 'new', updatedAt: '2026-06-05T00:00:00.000Z' })], 'acme');
        expect(ranked.map((item) => item.id)).toEqual(['new', 'old']);
    });

    it('returns everything for an empty term, bounded by the limit', () => {
        expect(rankPalette(candidates, '', 2)).toHaveLength(2);
        expect(rankPalette(candidates, 'nothing-matches')).toEqual([]);
    });
});
