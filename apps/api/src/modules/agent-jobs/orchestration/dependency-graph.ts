/**
 * Job dependencies as a DAG: `blockedBy` edges point from a blocker to the job it blocks. Pure, so the scheduler, the
 * API and the UI all agree on readiness, cycles and the critical path without touching the database.
 */

import { TERMINAL_STATES } from '../interfaces/agent-job-state';

export interface DependencyNode {
    id: string;
    state: string;
    /** Wall-clock duration used as the critical-path weight; queued jobs weigh nothing until they start. */
    durationMs?: number | null;
    priority?: number | null;
    blockedBy?: readonly string[];
}

export interface DependencyEdge {
    /** The job that must finish first. */
    blockerId: string;
    /** The job that waits. */
    blockedId: string;
}

export interface DependencyGraphNode extends DependencyNode {
    blockedBy: string[];
    blocks: string[];
    missingBlockers: string[];
    /** Every blocker succeeded; this job may start. */
    ready: boolean;
    /** At least one blocker is not successful yet. */
    waiting: boolean;
}

export interface DependencyGraph {
    nodes: DependencyGraphNode[];
    edges: DependencyEdge[];
    order: string[];
    cycles: string[][];
    ready: string[];
    blocked: string[];
    criticalPath: string[];
    criticalPathDurationMs: number;
}

const ids = (values: readonly string[] | undefined): string[] => [...new Set((values ?? []).filter((value) => typeof value === 'string' && value.trim()))];

const rank = (state: string): number => (state === 'SUCCEEDED' ? 3 : (TERMINAL_STATES as readonly string[]).includes(state) ? 2 : 1);

/** A dependency counts as satisfied only when the blocker succeeded; a failed blocker needs a person's decision. */
export const blockerSatisfied = (state: string): boolean => state === 'SUCCEEDED';

export const buildDependencyGraph = (nodes: readonly DependencyNode[]): DependencyGraph => {
    const byId = new Map<string, DependencyNode>();
    for (const node of nodes) byId.set(node.id, node);
    const blocks = new Map<string, string[]>();
    const edges: DependencyEdge[] = [];
    const blockedByOf = new Map<string, string[]>();

    for (const node of nodes) {
        const blockedBy = ids(node.blockedBy).filter((id) => id !== node.id);
        blockedByOf.set(node.id, blockedBy);
        for (const blockerId of blockedBy) {
            if (!byId.has(blockerId)) continue;
            edges.push({ blockerId, blockedId: node.id });
            const list = blocks.get(blockerId);
            if (list) list.push(node.id);
            else blocks.set(blockerId, [node.id]);
        }
    }

    const graphNodes: DependencyGraphNode[] = nodes.map((node) => {
        const blockedBy = blockedByOf.get(node.id) ?? [];
        const missingBlockers = blockedBy.filter((id) => !byId.has(id));
        const waiting = blockedBy.some((id) => !byId.has(id) || !blockerSatisfied(byId.get(id)!.state));
        return {
            ...node,
            blockedBy,
            blocks: [...(blocks.get(node.id) ?? [])],
            missingBlockers,
            ready: !waiting,
            waiting,
        };
    });

    // Kahn's algorithm: deterministic order, then sorted leftovers name the cycle members.
    const indegree = new Map<string, number>(graphNodes.map((node) => [node.id, node.blockedBy.filter((id) => byId.has(id)).length]));
    const dependents = new Map<string, string[]>();
    for (const edge of edges) {
        const list = dependents.get(edge.blockerId);
        if (list) list.push(edge.blockedId);
        else dependents.set(edge.blockerId, [edge.blockedId]);
    }
    const queue = graphNodes.filter((node) => (indegree.get(node.id) ?? 0) === 0).map((node) => node.id).sort();
    const order: string[] = [];
    while (queue.length) {
        const id = queue.shift()!;
        order.push(id);
        for (const dependent of [...(dependents.get(id) ?? [])].sort()) {
            const next = (indegree.get(dependent) ?? 0) - 1;
            indegree.set(dependent, next);
            if (next === 0) {
                queue.push(dependent);
                queue.sort();
            }
        }
    }
    const cycles: string[][] = order.length === graphNodes.length ? [] : [graphNodes.filter((node) => !order.includes(node.id)).map((node) => node.id).sort()];

    // Longest weighted path over the topological order. A cycle makes the path meaningless, so it is empty then.
    const best = new Map<string, { weight: number; path: string[] }>();
    if (!cycles.length) {
        for (const id of order) {
            const node = byId.get(id)!;
            const weight = Math.max(0, typeof node.durationMs === 'number' && Number.isFinite(node.durationMs) ? node.durationMs : 0);
            let head = { weight: 0, path: [] as string[] };
            for (const blockerId of ids(node.blockedBy)) {
                const candidate = best.get(blockerId);
                if (candidate && candidate.weight > head.weight) head = candidate;
            }
            best.set(id, { weight: head.weight + weight, path: [...head.path, id] });
        }
    }
    const critical = [...best.values()].sort((left, right) => right.weight - left.weight || left.path.join(',').localeCompare(right.path.join(',')))[0] ?? { weight: 0, path: [] };

    const ranked = [...graphNodes].sort((left, right) => rank(right.state) - rank(left.state) || (right.priority ?? 0) - (left.priority ?? 0) || left.id.localeCompare(right.id));
    return {
        nodes: ranked,
        edges: edges.sort((left, right) => left.blockerId.localeCompare(right.blockerId) || left.blockedId.localeCompare(right.blockedId)),
        order,
        cycles,
        ready: graphNodes.filter((node) => node.ready && !(TERMINAL_STATES as readonly string[]).includes(node.state)).map((node) => node.id).sort(),
        blocked: graphNodes.filter((node) => node.waiting).map((node) => node.id).sort(),
        criticalPath: critical.path,
        criticalPathDurationMs: critical.weight,
    };
};

const reaches = (nodes: ReadonlyMap<string, DependencyNode>, from: string, target: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
        const id = stack.pop()!;
        if (id === target) return true;
        if (seen.has(id)) continue;
        seen.add(id);
        for (const next of nodes.get(id)?.blockedBy ?? []) if (nodes.has(next)) stack.push(next);
    }
    return false;
};

/** Adds `blockerId -> blockedId`; refuses a self-edge, an unknown job or an edge that would close a cycle. */
export const validateDependency = (nodes: readonly DependencyNode[], blockedId: string, blockerId: string): { ok: boolean; reason?: string } => {
    if (!blockedId || !blockerId) return { ok: false, reason: 'both jobs are required' };
    if (blockedId === blockerId) return { ok: false, reason: 'a job cannot block itself' };
    const byId = new Map(nodes.map((node) => [node.id, node] as const));
    if (!byId.has(blockedId)) return { ok: false, reason: `unknown blocked job ${blockedId}` };
    if (!byId.has(blockerId)) return { ok: false, reason: `unknown blocker ${blockerId}` };
    // A cycle appears when the blocker already depends on the blocked job through its own blockers.
    if (reaches(byId, blockerId, blockedId)) return { ok: false, reason: `${blockerId} already depends on ${blockedId}; this edge would close a cycle` };
    if ((byId.get(blockedId)!.blockedBy ?? []).includes(blockerId)) return { ok: false, reason: `${blockerId} already blocks ${blockedId}` };
    return { ok: true };
};
