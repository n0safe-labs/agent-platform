import { effectiveHarnessTools, type HarnessBudgets, type HarnessPhaseRole, type HarnessSpec } from './spec';

/** One phase as a graph node: enough to draw it, nothing that needs a runtime. */
export interface HarnessDagNode {
    id: string;
    name: string;
    role: HarnessPhaseRole;
    /** Layer index, entry phases at 0. Cyclic/unreachable nodes still get a slot so the graph stays drawable. */
    level: number;
    requires: string[];
    tools: string[];
    budgets: HarnessBudgets;
    /** No entry path reaches this phase (`requires` is unknown or itself unreachable). */
    unreachable: boolean;
    /** The phase takes part in a dependency cycle. */
    cyclic: boolean;
}

/** `from` must run before `to`. */
export interface HarnessDagEdge {
    from: string;
    to: string;
}

export interface HarnessDag {
    nodes: HarnessDagNode[];
    edges: HarnessDagEdge[];
    /** Node ids per layer, entry phases first. */
    levels: string[][];
    /** Every dependency cycle as the ids taking part, each sorted. */
    cycles: string[][];
    cyclic: string[];
    unreachable: string[];
    /** `requires` entries naming phases the harness does not define. */
    missingRequires: Array<{ phaseId: string; requires: string[] }>;
}

/** Strongly connected components of size > 1, plus self-loops, are the cycles. Deterministic order. */
function findCycles(phases: HarnessSpec['phases']): string[][] {
    const edges = new Map<string, string[]>();
    for (const phase of phases) edges.set(phase.id, [...new Set(phase.requires)]);

    let index = 0;
    const positions = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const cycles: string[][] = [];

    const strongConnect = (id: string): void => {
        positions.set(id, index);
        low.set(id, index);
        index++;
        stack.push(id);
        onStack.add(id);

        for (const next of edges.get(id) ?? []) {
            if (!edges.has(next)) continue;
            if (!positions.has(next)) {
                strongConnect(next);
                low.set(id, Math.min(low.get(id)!, low.get(next)!));
            } else if (onStack.has(next)) {
                low.set(id, Math.min(low.get(id)!, positions.get(next)!));
            }
        }

        if (low.get(id) !== positions.get(id)) return;
        const component: string[] = [];
        let member: string | undefined;
        do {
            member = stack.pop();
            if (member === undefined) break;
            onStack.delete(member);
            component.push(member);
        } while (member !== id);

        const selfLoop = component.length === 1 && (edges.get(component[0]!) ?? []).includes(component[0]!);
        if (component.length > 1 || selfLoop) cycles.push(component.sort());
    };

    for (const id of edges.keys()) if (!positions.has(id)) strongConnect(id);
    return cycles.sort((left, right) => (left[0] ?? '').localeCompare(right[0] ?? ''));
}

/** Entry-reachability, exactly as the linter computes it: every `requires` must be known and reachable. */
function reachableIds(spec: HarnessSpec): Set<string> {
    const known = new Set(spec.phases.map((phase) => phase.id));
    const reachable = new Set<string>();
    let changed = true;
    while (changed) {
        changed = false;
        for (const phase of spec.phases) {
            if (reachable.has(phase.id)) continue;
            if (phase.requires.every((required) => known.has(required) && reachable.has(required))) {
                reachable.add(phase.id);
                changed = true;
            }
        }
    }
    return reachable;
}

/**
 * Build the phase graph the Studio draws. Pure: no model, no worker, no clock.
 * A cycle is reported once; layering breaks the loop so the UI still has columns.
 */
export function buildHarnessDag(spec: HarnessSpec): HarnessDag {
    const cycles = findCycles(spec.phases);
    const cyclic = new Set(cycles.flat());
    const reachable = reachableIds(spec);
    const known = new Set(spec.phases.map((phase) => phase.id));
    const byId = new Map(spec.phases.map((phase) => [phase.id, phase]));
    const levels = new Map<string, number>();
    const visiting = new Set<string>();

    const levelOf = (id: string): number => {
        const cached = levels.get(id);
        if (cached !== undefined) return cached;
        if (visiting.has(id)) return 0;
        const phase = byId.get(id);
        if (!phase) return 0;
        visiting.add(id);
        const parents = phase.requires.filter((required) => known.has(required));
        const level = parents.length === 0 ? 0 : Math.max(...parents.map((required) => levelOf(required))) + 1;
        visiting.delete(id);
        levels.set(id, level);
        return level;
    };

    const missingRequires: Array<{ phaseId: string; requires: string[] }> = [];
    for (const phase of spec.phases) {
        const unknown = [...new Set(phase.requires.filter((required) => !known.has(required)))];
        if (unknown.length > 0) missingRequires.push({ phaseId: phase.id, requires: unknown });
    }

    const nodes: HarnessDagNode[] = spec.phases.map((phase) => ({
        id: phase.id,
        name: phase.name,
        role: phase.role,
        level: levelOf(phase.id),
        requires: [...phase.requires],
        tools: effectiveHarnessTools(spec, phase),
        budgets: phase.budgets,
        unreachable: !reachable.has(phase.id),
        cyclic: cyclic.has(phase.id),
    }));

    const edges: HarnessDagEdge[] = [];
    for (const phase of spec.phases) {
        for (const required of new Set(phase.requires)) {
            if (known.has(required)) edges.push({ from: required, to: phase.id });
        }
    }

    const layered: string[][] = [];
    for (const node of nodes) {
        while (layered.length <= node.level) layered.push([]);
        layered[node.level]!.push(node.id);
    }

    return {
        nodes,
        edges,
        levels: layered,
        cycles,
        cyclic: [...cyclic].sort(),
        unreachable: nodes.filter((node) => node.unreachable).map((node) => node.id),
        missingRequires,
    };
}
