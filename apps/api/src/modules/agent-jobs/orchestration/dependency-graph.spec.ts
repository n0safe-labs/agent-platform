import { describe, expect, it } from 'vitest';
import { buildDependencyGraph, validateDependency } from './dependency-graph';

const nodes = [
    { id: 'a', state: 'SUCCEEDED', durationMs: 1_000 },
    { id: 'b', state: 'QUEUED', durationMs: 2_000, blockedBy: ['a'] },
    { id: 'c', state: 'QUEUED', durationMs: 5_000, blockedBy: ['b'] },
    { id: 'd', state: 'RUNNING', durationMs: 4_000, blockedBy: ['a'] },
];

describe('buildDependencyGraph', () => {
    it('orders jobs, finds ready work and the critical path', () => {
        const graph = buildDependencyGraph(nodes);
        expect(graph.order).toEqual(['a', 'b', 'c', 'd']);
        expect(graph.ready).toEqual(['b', 'd']);
        expect(graph.blocked).toEqual(['c']);
        expect(graph.criticalPath).toEqual(['a', 'b', 'c']);
        expect(graph.criticalPathDurationMs).toBe(8_000);
        expect(graph.nodes.find((node) => node.id === 'a')?.blocks).toEqual(['b', 'd']);
        expect(graph.edges).toHaveLength(3);
        expect(graph.cycles).toEqual([]);
    });

    it('keeps a job blocked until every blocker succeeds', () => {
        const graph = buildDependencyGraph([
            { id: 'a', state: 'FAILED' },
            { id: 'b', state: 'QUEUED', blockedBy: ['a'] },
            { id: 'c', state: 'QUEUED', blockedBy: ['a', 'd'] },
            { id: 'd', state: 'SUCCEEDED' },
        ]);
        expect(graph.ready).toEqual([]);
        expect(graph.blocked).toEqual(['b', 'c']);
        expect(graph.nodes.find((node) => node.id === 'b')?.waiting).toBe(true);
    });

    it('reports missing blockers and cycles instead of hiding them', () => {
        const missing = buildDependencyGraph([{ id: 'a', state: 'QUEUED', blockedBy: ['gone'] }]);
        expect(missing.nodes[0].missingBlockers).toEqual(['gone']);
        expect(missing.blocked).toEqual(['a']);
        const cycle = buildDependencyGraph([
            { id: 'a', state: 'QUEUED', blockedBy: ['b'] },
            { id: 'b', state: 'QUEUED', blockedBy: ['a'] },
        ]);
        expect(cycle.cycles[0].sort()).toEqual(['a', 'b']);
        expect(cycle.criticalPath).toEqual([]);
    });
});

describe('validateDependency', () => {
    it('accepts a new edge between known, unrelated jobs', () => {
        expect(validateDependency(nodes, 'c', 'd')).toEqual({ ok: true });
    });

    it('refuses self, duplicate, unknown and cyclic edges', () => {
        expect(validateDependency(nodes, 'a', 'a').ok).toBe(false);
        expect(validateDependency(nodes, 'b', 'a')).toMatchObject({ ok: false });
        expect(validateDependency(nodes, 'b', 'missing').ok).toBe(false);
        const cyclic = validateDependency(nodes, 'a', 'c');
        expect(cyclic.ok).toBe(false);
        expect(cyclic.reason).toMatch(/cycle/);
    });
});
