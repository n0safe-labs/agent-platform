import { describe, expect, it } from 'vitest';
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, GRAPH_PAD, layoutDependencyGraph } from './job-graph';

const node = (id: string, over: Record<string, unknown> = {}) => ({ id, state: 'QUEUED', ...over });

describe('dependency graph layout', () => {
    it('puts a blocker left of the job it blocks and marks the critical path', () => {
        const layout = layoutDependencyGraph({
            graph: {
                nodes: [node('a'), node('b'), node('c')],
                edges: [
                    { blockerId: 'a', blockedId: 'b' },
                    { blockerId: 'b', blockedId: 'c' },
                ],
                criticalPath: ['a', 'b', 'c'],
            },
        });
        expect(layout.nodes.find((entry) => entry.id === 'a')).toMatchObject({ layer: 0, x: GRAPH_PAD, y: GRAPH_PAD });
        expect(layout.nodes.find((entry) => entry.id === 'b')?.layer).toBe(1);
        expect(layout.nodes.find((entry) => entry.id === 'c')?.layer).toBe(2);
        expect(layout.nodes.filter((entry) => entry.critical).map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
        expect(layout.edges.every((edge) => edge.critical && !edge.back)).toBe(true);
        expect(layout.width).toBe(GRAPH_PAD * 2 + 3 * GRAPH_NODE_WIDTH + 2 * 56);
    });

    it('stacks siblings in one column and keeps isolated jobs at layer zero', () => {
        const layout = layoutDependencyGraph({
            graph: {
                nodes: [node('root'), node('b', { priority: 5 }), node('a')],
                edges: [{ blockerId: 'root', blockedId: 'a' }, { blockerId: 'root', blockedId: 'b' }],
            },
        });
        const column = layout.nodes.filter((entry) => entry.layer === 1).sort((left, right) => left.row - right.row);
        expect(column.map((entry) => entry.id)).toEqual(['b', 'a']);
        expect(column[1]?.y).toBe(GRAPH_PAD + GRAPH_NODE_HEIGHT + 16);
        expect(layout.nodes.find((entry) => entry.id === 'root')?.layer).toBe(0);
    });

    it('breaks a cycle instead of hanging, and reports it', () => {
        const layout = layoutDependencyGraph({
            graph: {
                nodes: [node('a'), node('b')],
                edges: [
                    { blockerId: 'a', blockedId: 'b' },
                    { blockerId: 'b', blockedId: 'a' },
                ],
                cycles: [['a', 'b']],
            },
        });
        expect(layout.nodes).toHaveLength(2);
        expect(layout.edges.filter((edge) => edge.back)).toHaveLength(1);
        expect(layout.cycles).toEqual([['a', 'b']]);
        expect(layout.layerCount).toBe(2);
    });

    it('marks the focus job without inventing edges for unknown ids', () => {
        const layout = layoutDependencyGraph({
            jobId: 'focus',
            focus: node('focus', { state: 'WAITING_FOR_INPUT', blockedBy: ['gone'] }),
            graph: { nodes: [], edges: [] },
        });
        expect(layout.nodes.map((entry) => entry.id)).toEqual(['focus']);
        expect(layout.nodes[0]?.focused).toBe(true);
    });
});
