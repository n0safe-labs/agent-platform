/**
 * Latency budgets per phase, tool and model. A group is flagged when at least one sample exceeds its budget;
 * key-specific budgets win over the shared default.
 */

export const LATENCY_DIMENSIONS = ['phase', 'tool', 'model'] as const;
export type LatencyDimension = (typeof LATENCY_DIMENSIONS)[number];

export interface LatencySample {
    durationMs: number;
    phase?: string;
    tool?: string;
    model?: string;
}

export interface LatencyBudgets {
    phase?: Readonly<Record<string, number>>;
    tool?: Readonly<Record<string, number>>;
    model?: Readonly<Record<string, number>>;
    /** Fallback for every dimension when no key-specific budget exists. */
    default?: number;
}

export interface LatencyGroup {
    dimension: LatencyDimension;
    key: string;
    samples: number;
    violations: number;
    violationRate: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    budgetMs: number | null;
    exceeded: boolean;
}

export interface LatencyBudgetReport {
    groups: LatencyGroup[];
    violations: LatencyGroup[];
    ok: boolean;
}

const percentile = (sorted: readonly number[], p: number): number => {
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[index];
};

const budgetValue = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be a finite number`);
    if (value < 0) throw new RangeError(`${name} must be non-negative`);
    return value;
};

const dimensionKey = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
    return value.trim();
};

export const evaluateLatencyBudgets = (
    samples: readonly LatencySample[],
    budgets: LatencyBudgets = {},
): LatencyBudgetReport => {
    if (!Array.isArray(samples)) throw new TypeError('latency samples must be an array');
    for (const dimension of LATENCY_DIMENSIONS) {
        const configured = budgets[dimension];
        if (!configured) continue;
        for (const [key, value] of Object.entries(configured)) {
            dimensionKey(key, `${dimension} budget key`);
            budgetValue(value, `${dimension} budget "${key}"`);
        }
    }
    const fallback = budgets.default === undefined ? null : budgetValue(budgets.default, 'default budget');

    const groups = new Map<string, { dimension: LatencyDimension; key: string; durations: number[] }>();
    for (const [index, sample] of samples.entries()) {
        if (!sample || typeof sample !== 'object') throw new TypeError(`latency sample at index ${index} must be an object`);
        const duration = budgetValue(sample.durationMs, `latency sample at index ${index} durationMs`);
        for (const dimension of LATENCY_DIMENSIONS) {
            const raw = sample[dimension];
            if (raw === undefined) continue;
            const key = dimensionKey(raw, `latency sample at index ${index} ${dimension}`);
            const id = `${dimension}\u0000${key}`;
            const group = groups.get(id) ?? { dimension, key, durations: [] };
            group.durations.push(duration);
            groups.set(id, group);
        }
    }

    const order = new Map(LATENCY_DIMENSIONS.map((dimension, index) => [dimension, index]));
    const result: LatencyGroup[] = [...groups.values()]
        .map((group) => {
            const sorted = [...group.durations].sort((left, right) => left - right);
            const configured = budgets[group.dimension]?.[group.key];
            const budgetMs = configured ?? fallback;
            const violations = budgetMs === null ? 0 : sorted.filter((duration) => duration > budgetMs).length;
            return {
                dimension: group.dimension,
                key: group.key,
                samples: sorted.length,
                violations,
                violationRate: sorted.length === 0 ? 0 : violations / sorted.length,
                p50Ms: percentile(sorted, 0.5),
                p95Ms: percentile(sorted, 0.95),
                maxMs: sorted[sorted.length - 1],
                budgetMs,
                exceeded: violations > 0,
            };
        })
        .sort(
            (left, right) =>
                (order.get(left.dimension) ?? 0) - (order.get(right.dimension) ?? 0) || left.key.localeCompare(right.key),
        );

    const violations = result.filter((group) => group.exceeded);
    return { groups: result, violations, ok: violations.length === 0 };
};
