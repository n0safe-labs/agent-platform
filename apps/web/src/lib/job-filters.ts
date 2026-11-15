/** Saved job-page filters: a name and the values the table was showing. Kept in this browser only. */

export interface SavedJobFilter {
    id: string;
    name: string;
    state: string;
    repository: string;
    query: string;
    sort: 'createdAt' | 'updatedAt';
}

const KEY = 'ap-job-filters';
const MAX = 12;

const clean = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What a stored entry must look like; anything else is dropped rather than trusted. */
function normalize(value: unknown): SavedJobFilter | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = clean(entry.id).slice(0, 40);
    const name = clean(entry.name).trim().slice(0, 60);
    if (!id || !name) return null;
    return {
        id,
        name,
        state: clean(entry.state).slice(0, 40),
        repository: clean(entry.repository).slice(0, 200),
        query: clean(entry.query).slice(0, 120),
        sort: entry.sort === 'updatedAt' ? 'updatedAt' : 'createdAt',
    };
}

export function readSavedFilters(): SavedJobFilter[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(normalize).filter((entry): entry is SavedJobFilter => Boolean(entry)).slice(0, MAX) : [];
    } catch {
        return [];
    }
}

export function writeSavedFilters(list: SavedJobFilter[]): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
    } catch {
        /* storage blocked */
    }
}

/** Adds a preset, replacing one with the same name; the newest is first. */
export function addSavedFilter(list: SavedJobFilter[], entry: Omit<SavedJobFilter, 'id'>, id = String(Date.now())): SavedJobFilter[] {
    const name = entry.name.trim().slice(0, 60);
    if (!name) return list;
    return [{ ...entry, id, name }, ...list.filter((saved) => saved.name !== name)].slice(0, MAX);
}

export function removeSavedFilter(list: SavedJobFilter[], id: string): SavedJobFilter[] {
    return list.filter((entry) => entry.id !== id);
}

/** A one-line description of what a preset shows, for its tooltip. */
export function describeSavedFilter(entry: SavedJobFilter): string {
    return [entry.query && `“${entry.query}”`, entry.state, entry.repository, entry.sort === 'updatedAt' ? 'recently updated' : 'newest'].filter(Boolean).join(' · ');
}
