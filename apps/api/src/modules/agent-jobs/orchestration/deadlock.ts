/**
 * Circular-wait detection for parent/child and lease-wait graphs.
 *
 * Edges mean "from is blocked until to makes progress" (a child waiting on its parent, a job waiting for a lease holder).
 * A cycle is a deadlock. The first cycle in deterministic (sorted) order is reported together with a human explanation.
 */

export interface WaitEdge {
    from: string;
    to: string;
    /** Free-form label used in the explanation, e.g. "lease", "parent", "dependency". */
    kind?: string;
}

export interface CycleEdge {
    from: string;
    to: string;
    kind: string;
}

export interface DeadlockReport {
    /** Starts and ends with the same node, e.g. ["a", "b", "a"]. */
    cycle: string[];
    edges: CycleEdge[];
    explanation: string;
}

const describe = (edge: CycleEdge): string =>
    edge.kind && edge.kind !== 'wait' ? `${edge.from} waits on ${edge.to} (${edge.kind})` : `${edge.from} waits on ${edge.to}`;

export function detectDeadlock(edges: readonly WaitEdge[]): DeadlockReport | null {
    if (!Array.isArray(edges)) throw new TypeError('wait edges must be an array');

    const adjacency = new Map<string, CycleEdge[]>();
    for (const edge of edges) {
        if (typeof edge !== 'object' || edge === null) throw new TypeError('wait edge must be an object');
        if (typeof edge.from !== 'string' || edge.from.trim() === '' || typeof edge.to !== 'string' || edge.to.trim() === '') {
            throw new TypeError('wait edge needs non-empty from and to ids');
        }
        const normalized: CycleEdge = { from: edge.from, to: edge.to, kind: edge.kind ?? 'wait' };
        const list = adjacency.get(edge.from) ?? [];
        if (!list.some((existing) => existing.to === normalized.to && existing.kind === normalized.kind)) list.push(normalized);
        adjacency.set(edge.from, list);
    }

    const nodes = [...adjacency.keys()].sort();
    for (const list of adjacency.values()) {
        list.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
    }

    const state = new Map<string, 0 | 1 | 2>();
    const path: string[] = [];

    const visit = (id: string): string[] | null => {
        state.set(id, 1);
        path.push(id);
        for (const edge of adjacency.get(id) ?? []) {
            const seen = state.get(edge.to) ?? 0;
            if (seen === 1) return [...path.slice(path.indexOf(edge.to)), edge.to];
            if (seen === 0) {
                const found = visit(edge.to);
                if (found) return found;
            }
        }
        path.pop();
        state.set(id, 2);
        return null;
    };

    for (const id of nodes) {
        if ((state.get(id) ?? 0) !== 0) continue;
        const cycle = visit(id);
        if (cycle) return report(cycle, adjacency);
    }
    return null;
}

/** Alias kept for callers that prefer the find* name. */
export const findDeadlock = detectDeadlock;

const report = (cycle: string[], adjacency: Map<string, CycleEdge[]>): DeadlockReport => {
    const edges: CycleEdge[] = [];
    for (let index = 0; index < cycle.length - 1; index += 1) {
        const from = cycle[index];
        const to = cycle[index + 1];
        const edge = (adjacency.get(from) ?? []).find((candidate) => candidate.to === to);
        edges.push(edge ?? { from, to, kind: 'wait' });
    }
    const explanation =
        cycle.length === 2
            ? `Circular wait: ${cycle[0]} is waiting on itself.`
            : `Circular wait: ${edges.map(describe).join('; ')}.`;
    return { cycle, edges, explanation };
};
