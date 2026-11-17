/**
 * The job detail tabs: the run itself, then the evidence lenses, then the metadata. How the URL names one and which key
 * jumps to it. Pure: the page owns the router and the counts.
 */

export const JOB_TABS = ['session', 'changes', 'checks', 'logs', 'artifacts', 'cost', 'compare', 'details'] as const;
export type JobTab = (typeof JOB_TABS)[number];

export const JOB_TAB_META: Array<{ id: JobTab; label: string; shortcut: string }> = [
    { id: 'session', label: 'Session', shortcut: '1' },
    { id: 'changes', label: 'Changes', shortcut: '2' },
    { id: 'checks', label: 'Checks', shortcut: '3' },
    { id: 'logs', label: 'Logs', shortcut: '4' },
    { id: 'artifacts', label: 'Artifacts', shortcut: '5' },
    { id: 'cost', label: 'Cost', shortcut: '6' },
    { id: 'compare', label: 'Compare', shortcut: '7' },
    { id: 'details', label: 'Details', shortcut: '8' },
];

export const isJobTab = (value: unknown): value is JobTab => typeof value === 'string' && (JOB_TABS as readonly string[]).includes(value);

/** Tabs the old page used; an old bookmark still opens the closest lens instead of falling back to the first tab. */
const LEGACY_TABS: Record<string, JobTab> = { overview: 'session', flow: 'session', files: 'changes' };

/** An unknown or missing `?tab=` reads as Session, so an old link still opens. */
export const tabFromSearch = (search: unknown): JobTab => {
    const value = search && typeof search === 'object' && 'tab' in search ? (search as { tab?: unknown }).tab : search;
    if (isJobTab(value)) return value;
    if (typeof value === 'string' && Object.hasOwn(LEGACY_TABS, value)) return LEGACY_TABS[value]!;
    return 'session';
};

/** The search object to keep the tab shareable; Session is the default and stays out of the URL. */
export const tabSearch = (tab: JobTab): { tab?: JobTab } => (tab === 'session' ? {} : { tab });

/** `1`-`8` pick a tab; anything else (or a modifier chord) is not a shortcut. */
export function tabForKey(key: string, ctrl = false, meta = false, alt = false): JobTab | null {
    if (ctrl || meta || alt) return null;
    const index = Number(key) - 1;
    return Number.isInteger(index) && index >= 0 && index < JOB_TABS.length ? JOB_TABS[index]! : null;
}

/** A count that reads well in a tab: a number when there is something, empty when zero (nothing to badge). */
export const tabCount = (value: number | null | undefined): number | '' => (value && value > 0 ? value : '');
