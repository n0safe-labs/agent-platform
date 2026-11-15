import { describe, expect, it } from 'vitest';
import { planTaskGraph, TaskGraphError, validateTaskGraph, type TaskGraph } from './dag-planner';

const errorOf = (run: () => unknown): TaskGraphError => {
    try {
        run();
    } catch (error) {
        if (error instanceof TaskGraphError) return error;
        throw error;
    }
    throw new Error('expected the graph to be rejected');
};

const diamond: TaskGraph = {
    nodes: [{ id: 'a' }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['a'] }, { id: 'd', dependsOn: ['b', 'c'] }],
};

describe('planTaskGraph', () => {
    it('builds topological levels, batches and claim order for a diamond', () => {
        const plan = planTaskGraph(diamond);
        expect(plan.levels).toEqual([['a'], ['b', 'c'], ['d']]);
        expect(plan.batches).toEqual([['a'], ['b', 'c'], ['d']]);
        expect(plan.order).toEqual(['a', 'b', 'c', 'd']);
        expect(plan.maxParallel).toBeNull();
        expect(plan.nodes.map((node) => [node.id, node.level])).toEqual([
            ['a', 0],
            ['b', 1],
            ['c', 1],
            ['d', 2],
        ]);
    });

    it('splits levels into bounded batches when maxParallel is set', () => {
        const one = planTaskGraph(diamond, { maxParallel: 1 });
        expect(one.batches).toEqual([['a'], ['b'], ['c'], ['d']]);
        expect(one.nodes.map((node) => node.batch)).toEqual([0, 1, 2, 3]);

        const two = planTaskGraph(diamond, { maxParallel: 2 });
        expect(two.batches).toEqual([['a'], ['b', 'c'], ['d']]);
        expect(two.maxParallel).toBe(2);
    });

    it('deduplicates dependencies and tool hints without changing levels', () => {
        const plan = planTaskGraph({
            nodes: [
                { id: 'a', role: 'reviewer', tools: ['grep', 'grep', 'read'] },
                { id: 'b', dependsOn: ['a', 'a'] },
            ],
        });
        expect(plan.levels).toEqual([['a'], ['b']]);
        expect(plan.nodes[0]).toMatchObject({ role: 'reviewer', tools: ['grep', 'read'] });
        expect(plan.nodes[1]?.dependsOn).toEqual(['a']);
    });

    it('resolves per-node budgets over shared defaults', () => {
        const plan = planTaskGraph(
            {
                nodes: [
                    { id: 'a', budget: { maxTokens: 50, maxAttempts: 2 } },
                    { id: 'b', dependsOn: ['a'] },
                ],
            },
            { defaultBudget: { maxTokens: 100, maxMinutes: 5, maxCostUsd: 1 } },
        );
        expect(plan.nodes[0]?.budget).toEqual({ maxTokens: 50, maxMinutes: 5, maxAttempts: 2, maxCostUsd: 1 });
        expect(plan.nodes[1]?.budget).toEqual({ maxTokens: 100, maxMinutes: 5, maxAttempts: 1, maxCostUsd: 1 });
    });

    it('is deterministic for the same graph', () => {
        expect(planTaskGraph(diamond)).toEqual(planTaskGraph(diamond));
    });
});

describe('validateTaskGraph', () => {
    it('accepts a valid graph', () => {
        expect(() => validateTaskGraph(diamond)).not.toThrow();
    });

    it('rejects an empty graph', () => {
        const error = errorOf(() => validateTaskGraph({ nodes: [] }));
        expect(error.code).toBe('empty-graph');
        expect(error.message).toMatch(/no nodes/);
    });

    it('rejects duplicate, empty and untrimmed ids', () => {
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: 'a' }, { id: 'a' }] })).code).toBe('duplicate-node');
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: '  ' }] })).code).toBe('invalid-node');
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: ' a' }] })).code).toBe('invalid-node');
    });

    it('rejects self dependencies and unknown dependencies', () => {
        const self = errorOf(() => validateTaskGraph({ nodes: [{ id: 'a', dependsOn: ['a'] }] }));
        expect(self.code).toBe('self-dependency');
        expect(self.message).toContain('"a"');

        const unknown = errorOf(() => validateTaskGraph({ nodes: [{ id: 'a', dependsOn: ['ghost'] }] }));
        expect(unknown.code).toBe('unknown-dependency');
        expect(unknown.message).toContain('"ghost"');
    });

    it('reports a cycle with its path', () => {
        const error = errorOf(() =>
            validateTaskGraph({
                nodes: [
                    { id: 'a', dependsOn: ['b'] },
                    { id: 'b', dependsOn: ['c'] },
                    { id: 'c', dependsOn: ['a'] },
                ],
            }),
        );
        expect(error.code).toBe('cycle');
        expect(error.message).toBe('cycle detected: a -> b -> c -> a');
    });

    it('rejects invalid budgets', () => {
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: 'a', budget: { maxTokens: -1 } }] })).code).toBe('invalid-budget');
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: 'a', budget: { maxAttempts: 1.5 } }] })).code).toBe('invalid-budget');
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: 'a', budget: { maxMinutes: Number.POSITIVE_INFINITY } }] })).code).toBe(
            'invalid-budget',
        );
        expect(
            errorOf(() => validateTaskGraph({ nodes: [{ id: 'a' }] }, { defaultBudget: { maxCostUsd: -2 } })).code,
        ).toBe('invalid-budget');
    });

    it('rejects invalid node hints, parallelism and shapes', () => {
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: 'a', role: ' ' }] })).code).toBe('invalid-node');
        expect(errorOf(() => validateTaskGraph({ nodes: [{ id: 'a', tools: [''] }] })).code).toBe('invalid-node');
        expect(errorOf(() => validateTaskGraph(diamond, { maxParallel: 0 })).code).toBe('invalid-parallelism');
        expect(errorOf(() => validateTaskGraph(diamond, { maxParallel: 1.2 })).code).toBe('invalid-parallelism');
        expect(errorOf(() => validateTaskGraph({ nodes: 'nope' } as unknown as TaskGraph)).code).toBe('invalid-graph');
    });
});
