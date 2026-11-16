/**
 * The jobs list as a parent/child tree, over the rows already on the page.
 * Pure: pagination, filters and sorting still decide which rows exist and their order;
 * this only places a child directly after its parent.
 */

export interface JobTreeInput {
    id: string;
    parentJobId?: string | null;
}

export interface JobTreeRow<T> {
    job: T;
    /** Nesting level: 0 for a root, 1 for a child, and so on. */
    depth: number;
    /** Direct children present on the page (rendered or collapsed). */
    childCount: number;
    /** Its parent is not among the rows on this page. */
    parentOutside: boolean;
}

export function nestJobs<T extends JobTreeInput>(rows: T[], collapsed: ReadonlySet<string> = new Set()): JobTreeRow<T>[] {
    const byId = new Set(rows.map((row) => row.id));
    const children = new Map<string, T[]>();
    for (const row of rows) {
        const parent = row.parentJobId;
        if (!parent || parent === row.id || !byId.has(parent)) continue;
        const siblings = children.get(parent) ?? [];
        siblings.push(row);
        children.set(parent, siblings);
    }

    const out: JobTreeRow<T>[] = [];
    const seen = new Set<string>();
    // A hidden descendant still belongs to its parent: never re-show it as a root.
    const hide = (job: T) => {
        if (seen.has(job.id)) return;
        seen.add(job.id);
        for (const kid of children.get(job.id) ?? []) hide(kid);
    };
    const walk = (job: T, depth: number, parentOutside: boolean) => {
        if (seen.has(job.id)) return;
        seen.add(job.id);
        const kids = children.get(job.id) ?? [];
        out.push({ job, depth, childCount: kids.length, parentOutside });
        // ponytail: collapse hides descendants only; add a "show all" when trees get deep.
        if (collapsed.has(job.id)) for (const kid of kids) hide(kid);
        else for (const kid of kids) walk(kid, depth + 1, false);
    };

    for (const row of rows) {
        if (seen.has(row.id)) continue;
        const parent = row.parentJobId;
        // A child whose parent is on the page is reached from that parent.
        if (parent && parent !== row.id && byId.has(parent)) continue;
        walk(row, 0, parent ? !byId.has(parent) : false);
    }
    // A cycle has no root; show its rows rather than dropping them.
    for (const row of rows) if (!seen.has(row.id)) walk(row, 0, Boolean(row.parentJobId));
    return out;
}
