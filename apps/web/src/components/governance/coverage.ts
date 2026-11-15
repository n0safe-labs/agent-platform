/**
 * Policy coverage over the boards the code host reports. Pure filtering so the counts and the rows can be checked
 * without a browser. A board is only ever as covered as the data says: no overlay means it inherits repository
 * policies, it is not silently counted as covered.
 */

export type CoverageState = 'policy' | 'exception' | 'none';

export const COVERAGE_LABEL: Record<CoverageState, string> = {
    policy: 'Has policy',
    exception: 'Exceptions',
    none: 'No policy',
};

/** The fields the panel needs from a board; `policy` mirrors the contract's nullable overlay. */
export interface CoverageItem {
    id: string;
    title: string;
    owner: string;
    platformName: string;
    url?: string | null;
    policy: { enabled: boolean; overrides: Record<string, unknown> } | null;
}

/**
 * `policy`: an enabled overlay that changes nothing. `exception`: an overlay that narrows the project, or one that
 * switches the bot off. `none`: no overlay at all, so the board inherits whatever its repositories allow.
 */
export function coverageState(item: Pick<CoverageItem, 'policy'>): CoverageState {
    if (!item.policy) return 'none';
    if (!item.policy.enabled) return 'exception';
    return Object.keys(item.policy.overrides ?? {}).length > 0 ? 'exception' : 'policy';
}

export type CoverageFilter = { query?: string; state?: CoverageState | 'all' };

export interface CoverageCounts extends Record<CoverageState, number> {
    total: number;
}

export interface CoverageResult {
    rows: CoverageItem[];
    /** Counts over the search matches, before the state filter: the filter never hides how much exists. */
    counts: CoverageCounts;
}

const matches = (item: CoverageItem, needle: string): boolean =>
    [item.title, item.owner, item.platformName].some((value) => value.toLowerCase().includes(needle));

export function coverageFilter(items: ReadonlyArray<CoverageItem>, filter: CoverageFilter = {}): CoverageResult {
    const needle = (filter.query ?? '').trim().toLowerCase();
    const searched = needle ? items.filter((item) => matches(item, needle)) : [...items];
    const counts: CoverageCounts = { policy: 0, exception: 0, none: 0, total: searched.length };
    for (const item of searched) counts[coverageState(item)] += 1;
    const state = filter.state ?? 'all';
    const rows = state === 'all' ? searched : searched.filter((item) => coverageState(item) === state);
    return { rows, counts };
}
