/**
 * The last few searches typed into quick open, kept locally. Small and capped: this is a convenience, not history.
 * Storage is injected in tests so the rules do not need a browser.
 */
export const RECENT_SEARCHES_KEY = 'ap-recent-searches';
export const RECENT_SEARCHES_LIMIT = 6;

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;

function browserStore(): Store {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

export function readRecentSearches(store: Store = browserStore()): string[] {
    try {
        const raw = store?.getItem(RECENT_SEARCHES_KEY);
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length >= 2).slice(0, RECENT_SEARCHES_LIMIT);
    } catch {
        return [];
    }
}

/** Adds a term at the front (case-insensitive duplicate removed) and keeps the list capped. */
export function rememberSearch(term: string, store: Store = browserStore()): string[] {
    const value = term.replace(/\s+/g, ' ').trim();
    if (value.length < 2) return readRecentSearches(store);
    const next = [value, ...readRecentSearches(store).filter((entry) => entry.toLowerCase() !== value.toLowerCase())].slice(0, RECENT_SEARCHES_LIMIT);
    try {
        store?.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
        // A full or disabled storage is not worth failing a search over.
    }
    return next;
}

export function forgetSearch(term: string, store: Store = browserStore()): string[] {
    const value = term.trim().toLowerCase();
    const next = readRecentSearches(store).filter((entry) => entry.toLowerCase() !== value);
    try {
        store?.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
        // Ignore storage failures.
    }
    return next;
}
