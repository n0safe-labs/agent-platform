/**
 * Per-tool heatmap: call counts, error rate and nearest-rank percentiles (p50/p95) of duration.
 * Percentile index is `ceil(p * n) - 1`, so small samples resolve to the slower observed call.
 */

export interface ToolCallSample {
    tool: string;
    durationMs: number;
    ok?: boolean;
    error?: boolean;
}

export interface ToolHeat {
    tool: string;
    calls: number;
    errors: number;
    errorRate: number;
    p50Ms: number;
    p95Ms: number;
    meanMs: number;
    maxMs: number;
    totalMs: number;
}

export interface ToolHeatmap {
    tools: ToolHeat[];
    totalCalls: number;
    totalErrors: number;
    overallErrorRate: number;
    slowestTool: string | null;
}

const percentile = (sorted: readonly number[], p: number): number => {
    if (sorted.length === 0) return 0;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[index];
};

export const buildToolHeatmap = (samples: readonly ToolCallSample[]): ToolHeatmap => {
    if (!Array.isArray(samples)) throw new TypeError('tool samples must be an array');
    const groups = new Map<string, { durations: number[]; errors: number }>();

    for (const [index, sample] of samples.entries()) {
        if (!sample || typeof sample !== 'object') throw new TypeError(`tool sample at index ${index} must be an object`);
        if (typeof sample.tool !== 'string' || sample.tool.trim() === '') {
            throw new TypeError(`tool sample at index ${index} needs a non-empty tool`);
        }
        if (typeof sample.durationMs !== 'number' || !Number.isFinite(sample.durationMs) || sample.durationMs < 0) {
            throw new RangeError(`tool sample at index ${index} durationMs must be finite and non-negative`);
        }
        if (sample.ok !== undefined && typeof sample.ok !== 'boolean') {
            throw new TypeError(`tool sample at index ${index} ok must be a boolean`);
        }
        if (sample.error !== undefined && typeof sample.error !== 'boolean') {
            throw new TypeError(`tool sample at index ${index} error must be a boolean`);
        }
        const tool = sample.tool.trim();
        const group = groups.get(tool) ?? { durations: [], errors: 0 };
        group.durations.push(sample.durationMs);
        if (sample.error === true || sample.ok === false) group.errors += 1;
        groups.set(tool, group);
    }

    const tools: ToolHeat[] = [...groups.entries()]
        .map(([tool, group]) => {
            const sorted = [...group.durations].sort((left, right) => left - right);
            const totalMs = sorted.reduce((sum, duration) => sum + duration, 0);
            return {
                tool,
                calls: sorted.length,
                errors: group.errors,
                errorRate: group.errors / sorted.length,
                p50Ms: percentile(sorted, 0.5),
                p95Ms: percentile(sorted, 0.95),
                meanMs: totalMs / sorted.length,
                maxMs: sorted[sorted.length - 1],
                totalMs,
            };
        })
        .sort((left, right) => right.calls - left.calls || left.tool.localeCompare(right.tool));

    const totalCalls = tools.reduce((sum, tool) => sum + tool.calls, 0);
    const totalErrors = tools.reduce((sum, tool) => sum + tool.errors, 0);
    const slowest = [...tools].sort(
        (left, right) => right.p95Ms - left.p95Ms || right.meanMs - left.meanMs || left.tool.localeCompare(right.tool),
    )[0];

    return {
        tools,
        totalCalls,
        totalErrors,
        overallErrorRate: totalCalls === 0 ? 0 : totalErrors / totalCalls,
        slowestTool: slowest?.tool ?? null,
    };
};
