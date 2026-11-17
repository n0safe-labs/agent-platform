/**
 * How tightly the jobs table packs a row. Comfortable is the default; compact only shortens the row, it never drops a
 * column. The choice follows the URL first (so a link keeps it) and this browser second.
 */

export type JobDensity = 'comfortable' | 'compact';

const KEY = 'ap-job-density';

export function parseJobDensity(value: unknown): JobDensity {
    return value === 'compact' ? 'compact' : 'comfortable';
}

export function readJobDensity(): JobDensity {
    if (typeof window === 'undefined') return 'comfortable';
    try {
        return parseJobDensity(window.localStorage.getItem(KEY));
    } catch {
        return 'comfortable';
    }
}

export function writeJobDensity(density: JobDensity): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(KEY, parseJobDensity(density));
    } catch {
        /* storage blocked */
    }
}

/** The row padding for each density; every other cell stays the same. */
export function densityRowClass(density: JobDensity): string {
    return density === 'compact' ? 'gap-y-0.5 py-1' : 'gap-y-1 py-2.5';
}
