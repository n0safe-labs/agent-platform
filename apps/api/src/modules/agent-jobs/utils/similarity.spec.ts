import { describe, expect, it } from 'vitest';
import { findSimilarIssues, jaccard, similarity, tokenize } from './similarity';

describe('tokenize', () => {
    it('lowercases, drops short tokens and stopwords', () => {
        expect(tokenize('The Login Page is BROKEN')).toEqual(['login', 'page', 'broken']);
        expect(tokenize('')).toEqual([]);
    });
});

describe('jaccard', () => {
    it('is 1 for identical sets and 0 for disjoint', () => {
        expect(jaccard(['a', 'b'], ['b', 'a'])).toBe(1);
        expect(jaccard(['a'], ['b'])).toBe(0);
        expect(jaccard([], ['b'])).toBe(0);
    });
});

describe('similarity / findSimilarIssues', () => {
    const target = { number: 1, title: 'Login page crashes on submit', body: 'Clicking submit throws a 500 error' };
    const candidates = [
        { number: 2, title: 'Login page crashes when submitting', body: 'submit throws 500 error' },
        { number: 3, title: 'Add dark mode theme', body: 'colors and css variables' },
        { number: 1, title: 'Login page crashes on submit', body: 'self' },
    ];

    it('scores near-duplicates highly and unrelated issues lowly', () => {
        expect(similarity(target, candidates[0])).toBeGreaterThan(similarity(target, candidates[1]));
    });

    it('excludes the target itself and sorts by score', () => {
        const result = findSimilarIssues(target, candidates, 0.1, 10);
        expect(result.map((r) => r.number)).toEqual([2]);
    });

    it('honours the threshold and limit', () => {
        expect(findSimilarIssues(target, candidates, 0.99, 10)).toEqual([]);
        expect(findSimilarIssues(target, candidates, 0, 1)).toHaveLength(1);
    });
});
