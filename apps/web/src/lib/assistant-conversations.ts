/** The conversation sidebar: order, unread marks and what was last read. Pure, with a tiny storage layer. */

export interface SortableConversation {
    id: string;
    title: string;
    pinned: boolean;
    updatedAt: string;
}

const time = (iso: string): number => {
    const ms = new Date(iso).getTime();
    return Number.isNaN(ms) ? 0 : ms;
};

/** Pinned conversations first, then the most recently touched; ties keep the title order for a stable list. */
export function sortConversations<T extends SortableConversation>(list: ReadonlyArray<T>): T[] {
    return [...list].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        const byTime = time(b.updatedAt) - time(a.updatedAt);
        if (byTime !== 0) return byTime;
        return a.title.localeCompare(b.title);
    });
}

export type SeenMap = Record<string, string>;

/** The conversations whose last update is newer than what was read. */
export function unreadIds(list: ReadonlyArray<SortableConversation>, seen: SeenMap): Set<string> {
    const unread = new Set<string>();
    for (const entry of list) {
        if (time(entry.updatedAt) > time(seen[entry.id] ?? '')) unread.add(entry.id);
    }
    return unread;
}

/** The seen map after reading one conversation; unchanged when it was already up to date. */
export function markSeen(seen: SeenMap, id: string, updatedAt: string): SeenMap {
    if (time(seen[id] ?? '') >= time(updatedAt)) return seen;
    return { ...seen, [id]: updatedAt };
}

const SEEN_KEY = 'ap-assistant-seen';
const MAX_SEEN = 200;

export function readSeen(): SeenMap {
    if (typeof window === 'undefined') return {};
    try {
        const raw = window.localStorage.getItem(SEEN_KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        return typeof parsed === 'object' && parsed !== null ? (parsed as SeenMap) : {};
    } catch {
        return {};
    }
}

export function writeSeen(seen: SeenMap): void {
    if (typeof window === 'undefined') return;
    try {
        // Only the most recent conversations matter; the map never grows without bound.
        const trimmed = Object.fromEntries(Object.entries(seen).sort((a, b) => time(b[1]) - time(a[1])).slice(0, MAX_SEEN));
        window.localStorage.setItem(SEEN_KEY, JSON.stringify(trimmed));
    } catch {
        /* storage blocked */
    }
}
