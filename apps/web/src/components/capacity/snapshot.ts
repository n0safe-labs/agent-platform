import type { ProjectLoad } from '@/lib/capacity';

/**
 * The downloadable capacity picture: per-project active and queued work plus a totals row. Pure, so the CSV and the
 * table the page renders from it can be checked without a browser.
 */

export interface SnapshotRow {
    project: string;
    active: number;
    queued: number;
    waiting: number;
    /** Active plus queued: everything competing for a worker right now. */
    demand: number;
    /** Share of the whole demand, 0..1. Zero when nothing is running or queued. */
    share: number;
}

export interface CapacitySnapshot {
    rows: SnapshotRow[];
    totals: { active: number; queued: number; waiting: number; demand: number };
}

export function capacitySnapshot(loads: ReadonlyArray<ProjectLoad>): CapacitySnapshot {
    const demand = loads.reduce((sum, row) => sum + row.active + row.queued, 0);
    const rows = loads.map((row) => {
        const projectDemand = row.active + row.queued;
        return {
            project: row.project,
            active: row.active,
            queued: row.queued,
            waiting: row.waiting,
            demand: projectDemand,
            share: demand > 0 ? projectDemand / demand : 0,
        };
    });
    return {
        rows,
        totals: {
            active: rows.reduce((sum, row) => sum + row.active, 0),
            queued: rows.reduce((sum, row) => sum + row.queued, 0),
            waiting: rows.reduce((sum, row) => sum + row.waiting, 0),
            demand,
        },
    };
}

/** Quote a field only when it needs it; a project name may legitimately contain a comma or a quote. */
const cell = (value: string | number): string => {
    const text = String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const SNAPSHOT_HEADER = ['project', 'active', 'queued', 'waiting', 'demand', 'share_percent'] as const;

/** Header, one row per project, then an explicit totals row. */
export function snapshotCsv(snapshot: CapacitySnapshot): string {
    const lines = [SNAPSHOT_HEADER.join(',')];
    for (const row of snapshot.rows) {
        lines.push([row.project, row.active, row.queued, row.waiting, row.demand, (row.share * 100).toFixed(1)].map(cell).join(','));
    }
    lines.push(['Total (all projects)', snapshot.totals.active, snapshot.totals.queued, snapshot.totals.waiting, snapshot.totals.demand, snapshot.totals.demand > 0 ? '100.0' : '0.0'].join(','));
    return `${lines.join('\n')}\n`;
}

/** A name that sorts by day and is safe on every filesystem. */
export function snapshotFilename(now = new Date()): string {
    return `capacity-snapshot-${now.toISOString().slice(0, 10)}.csv`;
}
