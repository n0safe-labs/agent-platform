/**
 * The job detail tabs: which five lenses exist, how the URL names one, and which key jumps to it.
 * Pure: the page owns the router and the counts.
 */

export const JOB_TABS = ['overview', 'flow', 'files', 'checks', 'logs'] as const;
export type JobTab = (typeof JOB_TABS)[number];

export const JOB_TAB_META: Array<{ id: JobTab; label: string; shortcut: string }> = [
    { id: 'overview', label: 'Overview', shortcut: '1' },
    { id: 'flow', label: 'Flow', shortcut: '2' },
    { id: 'files', label: 'Files', shortcut: '3' },
    { id: 'checks', label: 'Checks', shortcut: '4' },
    { id: 'logs', label: 'Logs', shortcut: '5' },
];

export const isJobTab = (value: unknown): value is JobTab => typeof value === 'string' && (JOB_TABS as readonly string[]).includes(value);

/** An unknown or missing `?tab=` reads as Overview, so an old link still opens. */
export const tabFromSearch = (search: unknown): JobTab => {
    const value = search && typeof search === 'object' && 'tab' in search ? (search as { tab?: unknown }).tab : search;
    return isJobTab(value) ? value : 'overview';
};

/** The search object to keep the tab shareable; Overview is the default and stays out of the URL. */
export const tabSearch = (tab: JobTab): { tab?: JobTab } => (tab === 'overview' ? {} : { tab });

/** `1`-`5` pick a tab; anything else (or a modifier chord) is not a shortcut. */
export function tabForKey(key: string, ctrl = false, meta = false, alt = false): JobTab | null {
    if (ctrl || meta || alt) return null;
    const index = Number(key) - 1;
    return Number.isInteger(index) && index >= 0 && index < JOB_TABS.length ? JOB_TABS[index]! : null;
}

/** A count that reads well in a tab: a number when there is something, empty when zero (nothing to badge). */
export const tabCount = (value: number | null | undefined): number | '' => (value && value > 0 ? value : '');
