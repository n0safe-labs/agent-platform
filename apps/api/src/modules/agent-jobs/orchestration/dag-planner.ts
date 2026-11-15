/**
 * Plans a task graph for multi-agent orchestration.
 *
 * The graph is validated before anything is scheduled: ids must be unique, dependencies must exist, a node cannot depend on
 * itself, the graph must be acyclic and budgets must be sane. Valid graphs are turned into topological levels (everything in
 * a level can start together) and bounded parallel batches. Pure and deterministic.
 */

export const BUDGET_KEYS = ['maxTokens', 'maxMinutes', 'maxAttempts', 'maxCostUsd'] as const;
export type BudgetKey = (typeof BUDGET_KEYS)[number];

export interface NodeBudget {
    maxTokens?: number;
    maxMinutes?: number;
    maxAttempts?: number;
    maxCostUsd?: number;
}

export interface ResolvedBudget {
    maxTokens: number | null;
    maxMinutes: number | null;
    maxAttempts: number;
    maxCostUsd: number | null;
}

export interface TaskNode {
    id: string;
    /** Ids of the nodes that must finish first. */
    dependsOn?: readonly string[];
    budget?: NodeBudget;
    role?: string;
    tools?: readonly string[];
}

export interface TaskGraph {
    nodes: readonly TaskNode[];
}

export interface GraphOptions {
    /** Split each topological level into batches of at most this many nodes. Unlimited when omitted. */
    maxParallel?: number;
    /** Applied to every node, overridden by the node's own budget. */
    defaultBudget?: NodeBudget;
}

export interface PlannedNode {
    id: string;
    level: number;
    /** Global batch index across all levels. */
    batch: number;
    dependsOn: string[];
    budget: ResolvedBudget;
    role: string | null;
    tools: string[];
}

export interface TaskGraphPlan {
    /** Topological levels; every node inside one level has all its dependencies in earlier levels. */
    levels: string[][];
    /** Parallel-ready groups, respecting maxParallel (one batch per level when unlimited). */
    batches: string[][];
    /** Every id in claim order: level by level. */
    order: string[];
    nodes: PlannedNode[];
    /** null means unbounded. */
    maxParallel: number | null;
}

export type TaskGraphErrorCode =
    | 'invalid-graph'
    | 'empty-graph'
    | 'invalid-node'
    | 'duplicate-node'
    | 'unknown-dependency'
    | 'self-dependency'
    | 'cycle'
    | 'invalid-budget'
    | 'invalid-parallelism';

export class TaskGraphError extends Error {
    constructor(
        readonly code: TaskGraphErrorCode,
        message: string,
    ) {
        super(message);
        this.name = 'TaskGraphError';
    }
}

interface NormalizedNode {
    id: string;
    dependsOn: string[];
    budget: ResolvedBudget;
    role: string | null;
    tools: string[];
}

const fail = (code: TaskGraphErrorCode, message: string): never => {
    throw new TaskGraphError(code, message);
};

const readBudget = (value: unknown, owner: string): NodeBudget => {
    if (value === undefined) return {};
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        fail('invalid-budget', `${owner} budget must be an object`);
    }
    const source = value as Record<string, unknown>;
    const budget: NodeBudget = {};
    for (const key of BUDGET_KEYS) {
        const raw = source[key];
        if (raw === undefined) continue;
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
            fail('invalid-budget', `${owner} budget.${key} must be a finite, non-negative number`);
            continue;
        }
        if (key === 'maxAttempts' && (!Number.isInteger(raw) || raw < 1)) {
            fail('invalid-budget', `${owner} budget.maxAttempts must be a positive integer`);
            continue;
        }
        budget[key] = raw;
    }
    return budget;
};

const resolveBudget = (node: NodeBudget, defaults: NodeBudget): ResolvedBudget => ({
    maxTokens: node.maxTokens ?? defaults.maxTokens ?? null,
    maxMinutes: node.maxMinutes ?? defaults.maxMinutes ?? null,
    maxAttempts: node.maxAttempts ?? defaults.maxAttempts ?? 1,
    maxCostUsd: node.maxCostUsd ?? defaults.maxCostUsd ?? null,
});

const normalizeGraph = (graph: TaskGraph, options: GraphOptions): NormalizedNode[] => {
    if (typeof graph !== 'object' || graph === null || !Array.isArray(graph.nodes)) {
        fail('invalid-graph', 'graph.nodes must be an array');
    }
    if (graph.nodes.length === 0) fail('empty-graph', 'task graph has no nodes');

    const defaults = readBudget(options.defaultBudget, 'default');
    const seen = new Set<string>();
    const nodes: NormalizedNode[] = graph.nodes.map((raw, index) => {
        if (typeof raw !== 'object' || raw === null) fail('invalid-node', `node at index ${index} must be an object`);
        if (typeof raw.id !== 'string' || raw.id.trim() === '') {
            fail('invalid-node', `node at index ${index} must have a non-empty string id`);
        }
        if (raw.id !== raw.id.trim()) fail('invalid-node', `node id "${raw.id}" cannot start or end with whitespace`);
        if (seen.has(raw.id)) fail('duplicate-node', `duplicate node id "${raw.id}"`);
        seen.add(raw.id);

        if (raw.role !== undefined && (typeof raw.role !== 'string' || raw.role.trim() === '')) {
            fail('invalid-node', `node "${raw.id}" role must be a non-empty string`);
        }
        if (raw.tools !== undefined && !Array.isArray(raw.tools)) {
            fail('invalid-node', `node "${raw.id}" tools must be an array`);
        }
        const tools: string[] = [];
        for (const tool of raw.tools ?? []) {
            if (typeof tool !== 'string' || tool.trim() === '') {
                fail('invalid-node', `node "${raw.id}" tools must be non-empty strings`);
            }
            if (!tools.includes(tool)) tools.push(tool);
        }

        const dependsOn: string[] = [];
        for (const dependency of raw.dependsOn ?? []) {
            if (typeof dependency !== 'string' || dependency.trim() === '') {
                fail('invalid-node', `node "${raw.id}" has an invalid dependency`);
            }
            if (dependency === raw.id) fail('self-dependency', `node "${raw.id}" cannot depend on itself`);
            if (!dependsOn.includes(dependency)) dependsOn.push(dependency);
        }

        return {
            id: raw.id,
            dependsOn,
            budget: resolveBudget(readBudget(raw.budget, `node "${raw.id}"`), defaults),
            role: raw.role === undefined ? null : raw.role,
            tools,
        };
    });

    for (const node of nodes) {
        for (const dependency of node.dependsOn) {
            if (!seen.has(dependency)) {
                fail('unknown-dependency', `node "${node.id}" depends on unknown node "${dependency}"`);
            }
        }
    }

    if (options.maxParallel !== undefined) {
        const value = options.maxParallel;
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
            fail('invalid-parallelism', 'maxParallel must be a positive integer');
        }
    }

    return nodes;
};

const findCycle = (nodes: readonly NormalizedNode[]): string[] | null => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const state = new Map<string, 0 | 1 | 2>();

    const visit = (id: string, path: string[]): string[] | null => {
        state.set(id, 1);
        path.push(id);
        for (const dependency of byId.get(id)?.dependsOn ?? []) {
            const current = state.get(dependency) ?? 0;
            if (current === 1) return [...path.slice(path.indexOf(dependency)), dependency];
            if (current === 0) {
                const found = visit(dependency, path);
                if (found) return found;
            }
        }
        path.pop();
        state.set(id, 2);
        return null;
    };

    for (const node of nodes) {
        if ((state.get(node.id) ?? 0) !== 0) continue;
        const cycle = visit(node.id, []);
        if (cycle) return cycle;
    }
    return null;
};

const buildLevels = (nodes: readonly NormalizedNode[]): Map<string, number> => {
    const indegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const node of nodes) {
        indegree.set(node.id, node.dependsOn.length);
        dependents.set(node.id, []);
    }
    for (const node of nodes) {
        for (const dependency of node.dependsOn) dependents.get(dependency)?.push(node.id);
    }

    const queue = nodes.filter((node) => node.dependsOn.length === 0).map((node) => node.id);
    const level = new Map<string, number>();
    for (const id of queue) level.set(id, 0);

    for (let head = 0; head < queue.length; head += 1) {
        const id = queue[head];
        for (const dependent of dependents.get(id) ?? []) {
            const remaining = (indegree.get(dependent) ?? 0) - 1;
            indegree.set(dependent, remaining);
            if (remaining !== 0) continue;
            const dependencyLevels = nodes
                .find((node) => node.id === dependent)
                ?.dependsOn.map((dependency) => level.get(dependency) ?? 0) ?? [0];
            level.set(dependent, Math.max(...dependencyLevels) + 1);
            queue.push(dependent);
        }
    }

    if (queue.length !== nodes.length) {
        const cycle = findCycle(nodes);
        fail('cycle', `cycle detected: ${(cycle ?? ['?']).join(' -> ')}`);
    }
    return level;
};

/** Throws a TaskGraphError when the graph cannot be scheduled. */
export function validateTaskGraph(graph: TaskGraph, options: GraphOptions = {}): void {
    buildLevels(normalizeGraph(graph, options));
}

export function planTaskGraph(graph: TaskGraph, options: GraphOptions = {}): TaskGraphPlan {
    const nodes = normalizeGraph(graph, options);
    const maxParallel = options.maxParallel ?? null;
    const levelOf = buildLevels(nodes);

    const levels: string[][] = [];
    for (const node of nodes) {
        const level = levelOf.get(node.id) ?? 0;
        (levels[level] ??= []).push(node.id);
    }

    const batches: string[][] = [];
    const batchOf = new Map<string, number>();
    for (const level of levels) {
        for (let start = 0; start < level.length; ) {
            const end = maxParallel === null ? level.length : Math.min(level.length, start + maxParallel);
            const chunk = level.slice(start, end);
            const index = batches.length;
            batches.push(chunk);
            for (const id of chunk) batchOf.set(id, index);
            start = end;
        }
    }

    return {
        levels,
        batches,
        order: levels.flat(),
        maxParallel,
        nodes: nodes.map((node) => ({
            id: node.id,
            level: levelOf.get(node.id) ?? 0,
            batch: batchOf.get(node.id) ?? 0,
            dependsOn: node.dependsOn.slice(),
            budget: { ...node.budget },
            role: node.role,
            tools: node.tools.slice(),
        })),
    };
}
