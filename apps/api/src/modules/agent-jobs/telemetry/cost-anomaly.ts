/**
 * Cost spike detection against a historical baseline. A sample is anomalous when it exceeds any enabled criterion:
 * relative rise over the mean, absolute rise over the mean, or a z-score above the threshold.
 */

export interface CostObservation {
    id?: string;
    cost: number;
    at?: number;
}

export interface CostAnomalyOptions {
    /** Fractional rise over baseline mean, e.g. 0.5 flags costs above 150%. Defaults to 0.5. */
    relativeThreshold?: number;
    /** Absolute rise over baseline mean. Disabled when omitted. */
    absoluteThreshold?: number;
    /** Population z-score threshold. Defaults to 3. */
    zScoreThreshold?: number;
    minBaselineSamples?: number;
}

export type CostAnomalyReason = 'relative' | 'absolute' | 'zscore';

export interface CostBaselineStats {
    count: number;
    total: number;
    mean: number;
    median: number;
    stdDev: number;
    min: number;
    max: number;
}

export interface CostAnomalyResult {
    observation: CostObservation;
    cost: number;
    delta: number;
    ratio: number | null;
    zScore: number | null;
    reasons: CostAnomalyReason[];
    anomalous: boolean;
}

export interface CostAnomalyReport {
    baseline: CostBaselineStats;
    results: CostAnomalyResult[];
    anomalies: CostAnomalyResult[];
    thresholds: { relative: number; absolute: number | null; zScore: number };
}

const finite = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be a finite number`);
    return value;
};

const nonNegative = (value: unknown, name: string): number => {
    const result = finite(value, name);
    if (result < 0) throw new RangeError(`${name} must be non-negative`);
    return result;
};

const baselineStats = (values: readonly number[]): CostBaselineStats => {
    const sorted = [...values].sort((left, right) => left - right);
    const total = sorted.reduce((sum, value) => sum + value, 0);
    const mean = total / sorted.length;
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
    const variance = sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / sorted.length;
    return {
        count: sorted.length,
        total,
        mean,
        median,
        stdDev: Math.sqrt(variance),
        min: sorted[0],
        max: sorted[sorted.length - 1],
    };
};

export const detectCostAnomalies = (
    baseline: readonly number[],
    observations: readonly CostObservation[],
    options: CostAnomalyOptions = {},
): CostAnomalyReport => {
    if (!Array.isArray(baseline)) throw new TypeError('baseline must be an array');
    if (!Array.isArray(observations)) throw new TypeError('observations must be an array');
    const relative = options.relativeThreshold === undefined ? 0.5 : nonNegative(options.relativeThreshold, 'relativeThreshold');
    const absolute =
        options.absoluteThreshold === undefined ? null : nonNegative(options.absoluteThreshold, 'absoluteThreshold');
    const zScore = options.zScoreThreshold === undefined ? 3 : nonNegative(options.zScoreThreshold, 'zScoreThreshold');
    const minSamples = options.minBaselineSamples === undefined ? 1 : options.minBaselineSamples;
    if (!Number.isInteger(minSamples) || minSamples <= 0) throw new RangeError('minBaselineSamples must be a positive integer');
    if (baseline.length < minSamples) {
        throw new RangeError(`baseline needs at least ${minSamples} sample(s), received ${baseline.length}`);
    }
    const values = baseline.map((value, index) => nonNegative(value, `baseline[${index}]`));
    const stats = baselineStats(values);

    const results = observations.map((observation, index) => {
        if (!observation || typeof observation !== 'object') {
            throw new TypeError(`observation at index ${index} must be an object`);
        }
        if (observation.id !== undefined && (typeof observation.id !== 'string' || observation.id.trim() === '')) {
            throw new TypeError(`observation at index ${index} id must be a non-empty string`);
        }
        if (observation.at !== undefined) finite(observation.at, `observation at index ${index} at`);
        const cost = nonNegative(observation.cost, `observation at index ${index} cost`);
        const delta = cost - stats.mean;
        const ratio = stats.mean > 0 ? cost / stats.mean : null;
        const sampleZ = stats.stdDev > 0 ? delta / stats.stdDev : null;
        const reasons: CostAnomalyReason[] = [];
        if (cost > stats.mean * (1 + relative)) reasons.push('relative');
        if (absolute !== null && delta > absolute) reasons.push('absolute');
        if (sampleZ !== null && sampleZ > zScore) reasons.push('zscore');
        return {
            observation,
            cost,
            delta,
            ratio,
            zScore: sampleZ,
            reasons,
            anomalous: reasons.length > 0,
        };
    });

    return {
        baseline: stats,
        results,
        anomalies: results.filter((result) => result.anomalous),
        thresholds: { relative, absolute, zScore },
    };
};
