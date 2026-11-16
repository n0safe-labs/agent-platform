/**
 * Layout for the job dependency graph. Blockers sit left of the jobs they block; the longest chain is highlighted as the
 * critical path, and an edge that closes a cycle is drawn dashed instead of being allowed to loop forever.
 * Pure arithmetic: the component only draws the result.
 */

export type GraphNodeInput = {
    id: string;
    state: string;
    durationMs?: number | null;
    priority?: number | null;
    blockedBy?: string[];
    blocks?: string[];
    missingBlockers?: string[];
    ready?: boolean;
    waiting?: boolean;
};

export type GraphInput = {
    jobId?: string;
    focus?: GraphNodeInput | null;
    graph: {
        nodes: GraphNodeInput[];
        edges: Array<{ blockerId: string; blockedId: string }>;
        cycles?: string[][];
        criticalPath?: string[];
        criticalPathDurationMs?: number;
    };
};

export type LaidOutNode = {
    id: string;
    layer: number;
    row: number;
    x: number;
    y: number;
    node: GraphNodeInput;
    critical: boolean;
    focused: boolean;
};

export type LaidOutEdge = { from: string; to: string; critical: boolean; back: boolean };

export type GraphLayout = {
    nodes: LaidOutNode[];
    edges: LaidOutEdge[];
    width: number;
    height: number;
    layerCount: number;
    cycles: string[][];
    criticalPath: string[];
};

export const GRAPH_NODE_WIDTH = 176;
export const GRAPH_NODE_HEIGHT = 58;
export const GRAPH_GAP_X = 56;
export const GRAPH_GAP_Y = 16;
export const GRAPH_PAD = 12;

const emptyNode = (id: string): GraphNodeInput => ({ id, state: 'UNKNOWN' });

/** Edges that point at a node still on the DFS stack close a cycle; dropping them leaves a DAG to layer. */
function backEdges(ids: readonly string[], edges: ReadonlyArray<{ blockerId: string; blockedId: string }>): Set<string> {
    const out = new Map<string, string[]>(ids.map((id) => [id, []]));
    for (const edge of edges) out.get(edge.blockerId)?.push(edge.blockedId);
    const state = new Map<string, 0 | 1 | 2>();
    const back = new Set<string>();
    const visit = (id: string) => {
        state.set(id, 1);
        for (const next of out.get(id) ?? []) {
            const seen = state.get(next) ?? 0;
            if (seen === 1) back.add(`${id}\u0000${next}`);
            else if (seen === 0) visit(next);
        }
        state.set(id, 2);
    };
    for (const id of ids) if (!state.get(id)) visit(id);
    return back;
}

/** Longest-path layering over the acyclic edges: a job always sits one column right of its deepest blocker. */
function layerNodes(ids: readonly string[], edges: ReadonlyArray<{ blockerId: string; blockedId: string }>): Map<string, number> {
    const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
    const next = new Map<string, string[]>(ids.map((id) => [id, []]));
    for (const edge of edges) {
        next.get(edge.blockerId)?.push(edge.blockedId);
        indegree.set(edge.blockedId, (indegree.get(edge.blockedId) ?? 0) + 1);
    }
    const layer = new Map<string, number>(ids.map((id) => [id, 0]));
    const queue = ids.filter((id) => (indegree.get(id) ?? 0) === 0);
    for (let at = 0; at < queue.length; at += 1) {
        const id = queue[at]!;
        for (const to of next.get(id) ?? []) {
            layer.set(to, Math.max(layer.get(to) ?? 0, (layer.get(id) ?? 0) + 1));
            indegree.set(to, (indegree.get(to) ?? 1) - 1);
            if (indegree.get(to) === 0) queue.push(to);
        }
    }
    return layer;
}

export function layoutDependencyGraph(input: GraphInput): GraphLayout {
    const nodes = new Map<string, GraphNodeInput>();
    for (const node of input.graph.nodes) nodes.set(node.id, node);
    if (input.focus && !nodes.has(input.focus.id)) nodes.set(input.focus.id, input.focus);
    const edges: Array<{ blockerId: string; blockedId: string }> = [];
    for (const edge of input.graph.edges) {
        if (!edge.blockerId || !edge.blockedId) continue;
        if (!nodes.has(edge.blockerId)) nodes.set(edge.blockerId, emptyNode(edge.blockerId));
        if (!nodes.has(edge.blockedId)) nodes.set(edge.blockedId, emptyNode(edge.blockedId));
        edges.push(edge);
    }
    const ids = [...nodes.keys()].sort();
    const back = backEdges(ids, edges);
    const dag = edges.filter((edge) => !back.has(`${edge.blockerId}\u0000${edge.blockedId}`));
    const layers = layerNodes(ids, dag);
    const byLayer = new Map<number, string[]>();
    for (const id of ids) {
        const layer = layers.get(id) ?? 0;
        const row = byLayer.get(layer) ?? [];
        row.push(id);
        byLayer.set(layer, row);
    }
    const criticalPath = input.graph.criticalPath ?? [];
    const critical = new Set(criticalPath);
    const criticalEdges = new Set(criticalPath.slice(0, -1).map((id, index) => `${id}\u0000${criticalPath[index + 1]}`));
    const focusId = input.focus?.id ?? input.jobId ?? null;
    const laidOut: LaidOutNode[] = [];
    let rows = 0;
    for (const [layer, row] of [...byLayer.entries()].sort((left, right) => left[0] - right[0])) {
        row.sort((left, right) => {
            const a = nodes.get(left)!;
            const b = nodes.get(right)!;
            return (b.priority ?? 0) - (a.priority ?? 0) || left.localeCompare(right);
        });
        rows = Math.max(rows, row.length);
        row.forEach((id, index) => {
            laidOut.push({
                id,
                layer,
                row: index,
                x: GRAPH_PAD + layer * (GRAPH_NODE_WIDTH + GRAPH_GAP_X),
                y: GRAPH_PAD + index * (GRAPH_NODE_HEIGHT + GRAPH_GAP_Y),
                node: nodes.get(id)!,
                critical: critical.has(id),
                focused: id === focusId,
            });
        });
    }
    const layerCount = byLayer.size;
    return {
        nodes: laidOut,
        edges: edges.map((edge) => ({
            from: edge.blockerId,
            to: edge.blockedId,
            critical: criticalEdges.has(`${edge.blockerId}\u0000${edge.blockedId}`),
            back: back.has(`${edge.blockerId}\u0000${edge.blockedId}`),
        })),
        width: Math.max(GRAPH_NODE_WIDTH + GRAPH_PAD * 2, GRAPH_PAD * 2 + layerCount * GRAPH_NODE_WIDTH + Math.max(0, layerCount - 1) * GRAPH_GAP_X),
        height: Math.max(GRAPH_NODE_HEIGHT + GRAPH_PAD * 2, GRAPH_PAD * 2 + rows * GRAPH_NODE_HEIGHT + Math.max(0, rows - 1) * GRAPH_GAP_Y),
        layerCount,
        cycles: input.graph.cycles ?? [],
        criticalPath,
    };
}
