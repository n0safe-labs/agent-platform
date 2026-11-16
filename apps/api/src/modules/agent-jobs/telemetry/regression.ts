/**
 * Rolling-window regression detection.
 *
 * Compares a current window with a baseline window of the same harness/model and alerts when success drops or cost
 * and latency rise beyond the configured tolerance. Windows need a minimum sample count; a single bad run never
 * raises an alert.
 */

export type RegressionAlertKind = 'success-rate-drop' | 'cost-increase' | 'latency-increase' | 'stuck-rate-increase';

export interface WindowSample {
    success: boolean;
    costUsd: number;
    durationMs: number;
    stuck?: boolean;
}

export interface RegressionThresholds {
    /** Absolute drop in success rate (0..1). */
    successRateDrop?: number;
    /** Relative increase in average cost (0..1+). */
    costIncrease?: number;
    /** Relative increase in p95 duration (0..1+). */
    latencyIncrease?: number;
    /** Absolute increase in stuck rate (0..1). */
    stuckRateIncrease?: number;
    /** Minimum samples in each window. Defaults to 10. */
    minSamples?: number;
}

export interface WindowMetrics {
    jobs: number;
    successRate: number;
    avgCostUsd: number;
    p95LatencyMs: number;
    stuckRate: number;
}

export interface RegressionAlert {
    kind: RegressionAlertKind;
    baseline: number;
    current: number;
    delta: number;
    /** null when the baseline is zero and the current is not. */
    percentChange: number | null;
    severity: 'warning' | 'critical';
    message: string;
}

export interface RegressionReport {
    baseline: WindowMetrics;
    current: WindowMetrics;
    alerts: RegressionAlert[];
    /** True when either window is below `minSamples`; no alert is raised then. */
    insufficientData: boolean;
}

const share = (value: number | undefined, fallback: number, label: string): number => {
    const resolved = value ?? fallback;
    if (!Number.isFinite(resolved) || resolved < 0) throw new RangeError(`${label} must be a non-negative number`);
    return resolved;
};

const p95 = (values: readonly number[]): number => {
    if (!values.length) return 0;
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)];
};

export function windowMetrics(samples: readonly WindowSample[]): WindowMetrics {
    if (!samples.length) return { jobs: 0, successRate: 0, avgCostUsd: 0, p95LatencyMs: 0, stuckRate: 0 };
    return {
        jobs: samples.length,
        successRate: samples.filter((sample) => sample.success).length / samples.length,
        avgCostUsd: samples.reduce((sum, sample) => sum + (Number.isFinite(sample.costUsd) ? Math.max(0, sample.costUsd) : 0), 0) / samples.length,
        p95LatencyMs: p95(samples.map((sample) => (Number.isFinite(sample.durationMs) ? Math.max(0, sample.durationMs) : 0))),
        stuckRate: samples.filter((sample) => sample.stuck === true).length / samples.length,
    };
}

const percent = (baseline: number, current: number): number | null => (baseline === 0 ? (current === 0 ? 0 : null) : ((current - baseline) / baseline) * 100);

/** Split newest-last samples into a baseline and current window of `size`, dropping the oldest extra samples. */
export function rollingWindows<T>(samples: readonly T[], size: number): { baseline: T[]; current: T[] } {
    if (!Number.isInteger(size) || size <= 0) throw new RangeError('window size must be a positive integer');
    const usable = samples.slice(Math.max(0, samples.length - size * 2));
    return { baseline: usable.slice(0, size), current: usable.slice(size) };
}

export function detectRegression(baselineSamples: readonly WindowSample[], currentSamples: readonly WindowSample[], thresholds: RegressionThresholds = {}): RegressionReport {
    const minSamples = thresholds.minSamples ?? 10;
    if (!Number.isInteger(minSamples) || minSamples <= 0) throw new RangeError('minSamples must be a positive integer');
    const baseline = windowMetrics(baselineSamples);
    const current = windowMetrics(currentSamples);
    const insufficientData = baseline.jobs < minSamples || current.jobs < minSamples;
    if (insufficientData) return { baseline, current, alerts: [], insufficientData };

    const successDrop = share(thresholds.successRateDrop, 0.1, 'successRateDrop');
    const costIncrease = share(thresholds.costIncrease, 0.25, 'costIncrease');
    const latencyIncrease = share(thresholds.latencyIncrease, 0.25, 'latencyIncrease');
    const stuckIncrease = share(thresholds.stuckRateIncrease, 0.1, 'stuckRateIncrease');
    const alerts: RegressionAlert[] = [];

    const successDelta = baseline.successRate - current.successRate;
    if (successDelta > successDrop) {
        alerts.push({
            kind: 'success-rate-drop',
            baseline: baseline.successRate,
            current: current.successRate,
            delta: -successDelta,
            percentChange: percent(baseline.successRate, current.successRate),
            severity: successDelta >= successDrop * 2 ? 'critical' : 'warning',
            message: `Success rate fell from ${(baseline.successRate * 100).toFixed(1)}% to ${(current.successRate * 100).toFixed(1)}%`,
        });
    }
    const costDelta = baseline.avgCostUsd === 0 ? (current.avgCostUsd > 0 ? Number.POSITIVE_INFINITY : 0) : (current.avgCostUsd - baseline.avgCostUsd) / baseline.avgCostUsd;
    if (costDelta > costIncrease) {
        alerts.push({
            kind: 'cost-increase',
            baseline: baseline.avgCostUsd,
            current: current.avgCostUsd,
            delta: current.avgCostUsd - baseline.avgCostUsd,
            percentChange: percent(baseline.avgCostUsd, current.avgCostUsd),
            severity: costDelta >= costIncrease * 2 ? 'critical' : 'warning',
            message: `Average cost rose from $${baseline.avgCostUsd.toFixed(4)} to $${current.avgCostUsd.toFixed(4)} per job`,
        });
    }
    const latencyDelta = baseline.p95LatencyMs === 0 ? (current.p95LatencyMs > 0 ? Number.POSITIVE_INFINITY : 0) : (current.p95LatencyMs - baseline.p95LatencyMs) / baseline.p95LatencyMs;
    if (latencyDelta > latencyIncrease) {
        alerts.push({
            kind: 'latency-increase',
            baseline: baseline.p95LatencyMs,
            current: current.p95LatencyMs,
            delta: current.p95LatencyMs - baseline.p95LatencyMs,
            percentChange: percent(baseline.p95LatencyMs, current.p95LatencyMs),
            severity: latencyDelta >= latencyIncrease * 2 ? 'critical' : 'warning',
            message: `p95 latency rose from ${Math.round(baseline.p95LatencyMs)}ms to ${Math.round(current.p95LatencyMs)}ms`,
        });
    }
    const stuckDelta = current.stuckRate - baseline.stuckRate;
    if (stuckDelta > stuckIncrease) {
        alerts.push({
            kind: 'stuck-rate-increase',
            baseline: baseline.stuckRate,
            current: current.stuckRate,
            delta: stuckDelta,
            percentChange: percent(baseline.stuckRate, current.stuckRate),
            severity: stuckDelta >= stuckIncrease * 2 ? 'critical' : 'warning',
            message: `Stuck rate rose from ${(baseline.stuckRate * 100).toFixed(1)}% to ${(current.stuckRate * 100).toFixed(1)}%`,
        });
    }
    return { baseline, current, alerts, insufficientData: false };
}
