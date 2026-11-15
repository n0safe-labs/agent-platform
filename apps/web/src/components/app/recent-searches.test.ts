import { describe, expect, it } from 'vitest';
import { RECENT_SEARCHES_KEY, RECENT_SEARCHES_LIMIT, forgetSearch, readRecentSearches, rememberSearch } from './recent-searches';

function memoryStore() {
    const values = new Map<string, string>();
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        values,
    };
}

describe('recent searches', () => {
    it('starts empty and ignores malformed storage', () => {
        const store = memoryStore();
        expect(readRecentSearches(store)).toEqual([]);
        store.setItem(RECENT_SEARCHES_KEY, '{not json');
        expect(readRecentSearches(store)).toEqual([]);
        store.setItem(RECENT_SEARCHES_KEY, JSON.stringify(['a', 42, null]));
        expect(readRecentSearches(store)).toEqual([]);
    });

    it('puts the newest term first and removes a case-insensitive duplicate', () => {
        const store = memoryStore();
        rememberSearch('release notes', store);
        rememberSearch('failed jobs', store);
        rememberSearch('Release Notes', store);
        expect(readRecentSearches(store)).toEqual(['Release Notes', 'failed jobs']);
    });

    it('caps the list and lets a term be forgotten', () => {
        const store = memoryStore();
        for (let index = 0; index < RECENT_SEARCHES_LIMIT + 3; index++) rememberSearch(`term ${index}`, store);
        const kept = readRecentSearches(store);
        expect(kept).toHaveLength(RECENT_SEARCHES_LIMIT);
        expect(kept[0]).toBe(`term ${RECENT_SEARCHES_LIMIT + 2}`);
        expect(forgetSearch(kept[0]!, store)).not.toContain(kept[0]);
    });

    it('does not store a one-character term', () => {
        const store = memoryStore();
        rememberSearch('a', store);
        expect(readRecentSearches(store)).toEqual([]);
    });
});
