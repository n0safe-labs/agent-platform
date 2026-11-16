/**
 * Per-project SLOs. Targets are minimums for success and maximums for latency, cost and stuck time. `evaluate` returns
 * the measured metrics plus every breached target; `SloMonitor` keeps the latest targets per project and records each
 * breach once, so a dashboard can alert without duplicating events on every evaluation.
 */

export type SloMetric = 'success-rate' | 'p95-latency' | 'avg-cost' | 'stuck-rate';
export type SloSeverity = 'warning' | 'critical';

export interface SloTargets {
    /** Minimum share of successful jobs (0..1). */
    successRate?: number;
    /** Maximum p95 duration in milliseconds. */
    p95LatencyMs?: number;
    /** Maximum average cost in USD per job. */
    avgCostUsd?: number;
    /** Maximum share of stuck jobs (0..1). */
    stuckRate?: number;
    /** A breach at or beyond this multiple of the threshold is critical. Defaults to 2. */
    criticalFactor?: number;
}

export interface JobOutcomeSample {
    success: boolean;
    durationMs: number;
    costUsd: number;
    stuck?: boolean;
}

export interface SloMetrics {
    jobs: number;
    successRate: number;
    p95LatencyMs: number;
    avgCostUsd: number;
    stuckRate: number;
}

export interface SloBreach {
    projectId: string;
    metric: SloMetric;
    threshold: number;
    actual: number;
    severity: SloSeverity;
    message: string;
    at: number;
}

export interface SloEvaluation {
    projectId: string;
    metrics: SloMetrics;
    breaches: SloBreach[];
    ok: boolean;
}

const finite = (value: number, label: string): number => {
    if (!Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
    return value;
};

const share = (value: number | undefined, label: string): number | undefined => {
    if (value === undefined) return undefined;
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError(`${label} must be between 0 and 1`);
    return value;
};

const ratio = (part: number, total: number): number => (total === 0 ? 0 : part / total);

/** Nearest-rank p95 over the samples. Zero jobs yields zero. */
export function p95(values: readonly number[]): number {
    if (!values.length) return 0;
    const sorted = [...values].sort((left, right) => left - right);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
    return sorted[index];
}

export function sloMetrics(samples: readonly JobOutcomeSample[]): SloMetrics {
    if (!samples.length) return { jobs: 0, successRate: 0, p95LatencyMs: 0, avgCostUsd: 0, stuckRate: 0 };
    const durations = samples.map((sample) => finite(sample.durationMs, 'durationMs'));
    const costs = samples.map((sample) => finite(sample.costUsd, 'costUsd'));
    return {
        jobs: samples.length,
        successRate: ratio(samples.filter((sample) => sample.success).length, samples.length),
        p95LatencyMs: p95(durations),
        avgCostUsd: costs.reduce((sum, cost) => sum + cost, 0) / samples.length,
        stuckRate: ratio(samples.filter((sample) => sample.stuck === true).length, samples.length),
    };
}

/** Evaluate one project's targets against a window of finished jobs. */
export function evaluateSlo(projectId: string, samples: readonly JobOutcomeSample[], targets: SloTargets, now: number = Date.now()): SloEvaluation {
    const metrics = sloMetrics(samples);
    const breaches: SloBreach[] = [];
    const criticalFactor = targets.criticalFactor ?? 2;
    if (!Number.isFinite(criticalFactor) || criticalFactor <= 1) throw new RangeError('criticalFactor must be greater than 1');

    const success = share(targets.successRate, 'successRate');
    if (success !== undefined && metrics.jobs > 0 && metrics.successRate < success) {
        breaches.push({
            projectId,
            metric: 'success-rate',
            threshold: success,
            actual: metrics.successRate,
            severity: success === 0 ? 'critical' : metrics.successRate < success / criticalFactor ? 'critical' : 'warning',
            message: `Success rate ${(metrics.successRate * 100).toFixed(1)}% is below the ${(success * 100).toFixed(1)}% target`,
            at: now,
        });
    }
    if (targets.p95LatencyMs !== undefined) {
        const threshold = finite(targets.p95LatencyMs, 'p95LatencyMs');
        if (metrics.jobs > 0 && metrics.p95LatencyMs > threshold) {
            breaches.push({
                projectId,
                metric: 'p95-latency',
                threshold,
                actual: metrics.p95LatencyMs,
                severity: metrics.p95LatencyMs >= threshold * criticalFactor ? 'critical' : 'warning',
                message: `p95 latency ${Math.round(metrics.p95LatencyMs)}ms exceeds ${threshold}ms`,
                at: now,
            });
        }
    }
    if (targets.avgCostUsd !== undefined) {
        const threshold = finite(targets.avgCostUsd, 'avgCostUsd');
        if (metrics.jobs > 0 && metrics.avgCostUsd > threshold) {
            breaches.push({
                projectId,
                metric: 'avg-cost',
                threshold,
                actual: metrics.avgCostUsd,
                severity: metrics.avgCostUsd >= threshold * criticalFactor ? 'critical' : 'warning',
                message: `Average cost $${metrics.avgCostUsd.toFixed(4)} exceeds $${threshold.toFixed(4)} per job`,
                at: now,
            });
        }
    }
    const stuck = share(targets.stuckRate, 'stuckRate');
    if (stuck !== undefined && metrics.jobs > 0 && metrics.stuckRate > stuck) {
        breaches.push({
            projectId,
            metric: 'stuck-rate',
            threshold: stuck,
            actual: metrics.stuckRate,
            severity: stuck === 0 ? 'critical' : metrics.stuckRate >= stuck * criticalFactor ? 'critical' : 'warning',
            message: `Stuck rate ${(metrics.stuckRate * 100).toFixed(1)}% exceeds ${(stuck * 100).toFixed(1)}%`,
            at: now,
        });
    }
    return { projectId, metrics, breaches, ok: breaches.length === 0 };
}

/** Keeps per-project targets and emits each breach once per metric until it clears. */
export class SloMonitor {
    private readonly targets = new Map<string, SloTargets>();
    private readonly firing = new Set<string>();

    constructor(private readonly onBreach?: (breach: SloBreach) => void) {}

    setTargets(projectId: string, targets: SloTargets): void {
        if (!projectId.trim()) throw new TypeError('projectId must be a non-empty string');
        this.targets.set(projectId, { ...targets });
    }

    targetsOf(projectId: string): SloTargets | undefined {
        return this.targets.get(projectId);
    }

    /** Evaluate and return only breaches that were not already firing. */
    evaluate(projectId: string, samples: readonly JobOutcomeSample[], now: number = Date.now()): SloEvaluation {
        const targets = this.targets.get(projectId);
        if (!targets) return { projectId, metrics: sloMetrics(samples), breaches: [], ok: true };
        const evaluation = evaluateSlo(projectId, samples, targets, now);
        const current = new Set(evaluation.breaches.map((breach) => breach.metric));
        const fresh = evaluation.breaches.filter((breach) => !this.firing.has(`${projectId}\u0000${breach.metric}`));
        for (const breach of fresh) {
            this.firing.add(`${projectId}\u0000${breach.metric}`);
            this.onBreach?.(breach);
        }
        for (const key of [...this.firing]) {
            const [id, metric] = key.split('\u0000');
            if (id === projectId && !current.has(metric as SloMetric)) this.firing.delete(key);
        }
        return { ...evaluation, breaches: fresh };
    }
}
