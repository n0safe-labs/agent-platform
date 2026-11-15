/** Open conversation tabs: a short, ordered list of ids, remembered in localStorage. */

export const MAX_CHAT_TABS = 8;

const STORAGE_KEY = 'ap-assistant-tabs';

/** Non-empty ids only, no duplicates, first occurrence wins, at most `max`. */
export function normalizeTabs(ids: readonly unknown[], max = MAX_CHAT_TABS): string[] {
    if (!Array.isArray(ids)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
        if (typeof id !== 'string') continue;
        const value = id.trim();
        if (!value || seen.has(value)) continue;
        seen.add(value);
        out.push(value);
        if (out.length >= max) break;
    }
    return out;
}

/** The tabs after opening `id`: an open tab keeps its place, a new one goes last; the oldest tabs fall off past `max`. */
export function openTab(ids: readonly unknown[], id: string, max = MAX_CHAT_TABS): string[] {
    const value = typeof id === 'string' ? id.trim() : '';
    if (!value) return normalizeTabs(ids, max);
    const tabs = normalizeTabs(ids, max);
    if (tabs.includes(value)) return tabs;
    return [...tabs, value].slice(-max);
}

/** Without `id`; `next` is the tab to show instead when the closed one was active (the one after it, else the one before). */
export function closeTab(ids: readonly unknown[], id: string): { tabs: string[]; next: string | null } {
    const tabs = normalizeTabs(ids);
    const index = tabs.indexOf(id);
    if (index < 0) return { tabs, next: null };
    const remaining = tabs.filter((entry) => entry !== id);
    return { tabs: remaining, next: remaining[Math.min(index, remaining.length - 1)] ?? null };
}

/** The stored tabs; storage can be blocked or hold junk, then there are none. */
export function readTabs(): string[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        return raw ? normalizeTabs(JSON.parse(raw)) : [];
    } catch {
        return [];
    }
}

export function writeTabs(ids: readonly string[]): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeTabs(ids)));
    } catch {
        /* storage blocked */
    }
}
