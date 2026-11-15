import { SEARCH_GROUP, type SearchGroups, type SearchHit } from './search.types';

/**
 * Groups hits by kind, drops duplicates (a workflow key can have many versions) and keeps the newest `limit` per group.
 * Pure so the ordering and totals are tested without a database.
 */
export function groupSearchHits(hits: SearchHit[], limit: number): SearchGroups {
    const seen = new Set<string>();
    const groups: SearchGroups = {
        jobs: { items: [], total: 0 },
        workflows: { items: [], total: 0 },
        notes: { items: [], total: 0 },
    };
    for (const hit of hits) {
        const key = `${hit.kind}:${hit.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        groups[SEARCH_GROUP[hit.kind]].items.push(hit);
    }
    for (const group of Object.values(groups)) {
        group.items.sort((left, right) => {
            const a = left.updatedAt ? Date.parse(left.updatedAt) : 0;
            const b = right.updatedAt ? Date.parse(right.updatedAt) : 0;
            return (Number.isNaN(b) ? 0 : b) - (Number.isNaN(a) ? 0 : a);
        });
        group.total = group.items.length;
        group.items = group.items.slice(0, Math.max(0, limit));
    }
    return groups;
}

export function totalHits(groups: SearchGroups): number {
    return groups.jobs.total + groups.workflows.total + groups.notes.total;
}
