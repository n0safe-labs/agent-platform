import { describe, expect, it } from 'vitest';
import { buildToolHeatmap } from './heatmap';

describe('buildToolHeatmap', () => {
    it('aggregates counts, percentiles and error rates per tool', () => {
        const heatmap = buildToolHeatmap([
            { tool: 'bash', durationMs: 10 },
            { tool: 'bash', durationMs: 20, error: true },
            { tool: 'bash', durationMs: 30 },
            { tool: 'bash', durationMs: 40, ok: false },
            { tool: 'read', durationMs: 5 },
        ]);
        expect(heatmap.tools.map((tool) => tool.tool)).toEqual(['bash', 'read']);
        expect(heatmap.tools[0]).toMatchObject({
            calls: 4,
            errors: 2,
            errorRate: 0.5,
            p50Ms: 20,
            p95Ms: 40,
            meanMs: 25,
            maxMs: 40,
            totalMs: 100,
        });
        expect(heatmap.tools[1]).toMatchObject({ calls: 1, errors: 0, p50Ms: 5, p95Ms: 5 });
        expect(heatmap.totalCalls).toBe(5);
        expect(heatmap.totalErrors).toBe(2);
        expect(heatmap.overallErrorRate).toBe(0.4);
        expect(heatmap.slowestTool).toBe('bash');
    });

    it('uses nearest-rank percentiles for small samples', () => {
        const heatmap = buildToolHeatmap([10, 20, 30].map((durationMs) => ({ tool: 't', durationMs })));
        expect(heatmap.tools[0].p50Ms).toBe(20);
        expect(heatmap.tools[0].p95Ms).toBe(30);
    });

    it('sorts ties by tool name and picks the slowest by p95 then mean', () => {
        const heatmap = buildToolHeatmap([
            { tool: 'b', durationMs: 10 },
            { tool: 'a', durationMs: 10 },
            { tool: 'c', durationMs: 20 },
        ]);
        expect(heatmap.tools.map((tool) => tool.tool)).toEqual(['a', 'b', 'c']);
        expect(heatmap.slowestTool).toBe('c');
    });

    it('handles an empty sample list', () => {
        expect(buildToolHeatmap([])).toMatchObject({
            tools: [],
            totalCalls: 0,
            totalErrors: 0,
            overallErrorRate: 0,
            slowestTool: null,
        });
    });

    it('validates samples', () => {
        expect(() => buildToolHeatmap([{ tool: '', durationMs: 1 }])).toThrow(TypeError);
        expect(() => buildToolHeatmap([{ tool: 't', durationMs: -1 }])).toThrow(RangeError);
        expect(() => buildToolHeatmap([{ tool: 't', durationMs: 1, ok: 'yes' as never }])).toThrow(TypeError);
    });
});
