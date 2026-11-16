/**
 * Fleet performance per harness document/version, plus the metrics rows the quality page exports as CSV.
 *
 * Pure: the caller supplies finished jobs (state, timestamps, cost, harness tag). Success rate excludes cancellations;
 * a cancelled run is a person's choice, not a harness failure. Durations are wall-clock `finishedAt - startedAt`.
 */

export interface HarnessJobSample {
    id: string;
    repository: string;
    role: string;
    state: string;
    createdAt: string;
    startedAt?: string | null;
    finishedAt?: string | null;
    failureKind?: string | null;
    failureMessage?: string | null;
    /** Harness document key; null = the platform's own/default prompt. */
    harnessDocument?: string | null;
    harnessVersion?: number | null;
    harnessVariant?: string | null;
    costUsd?: number | null;
}

export interface HarnessGroup {
    key: string;
    document: string;
    version: number | null;
    variant: string | null;
    jobs: number;
    finished: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    /** `succeeded / (succeeded + failed)`; cancelled runs are not in the denominator. */
    successRate: number;
    medianDurationMs: number | null;
    p95DurationMs: number | null;
    meanCostUsd: number | null;
    costedJobs: number;
}

export interface HarnessReport {
    groups: HarnessGroup[];
    totals: Omit<HarnessGroup, 'key' | 'document' | 'version' | 'variant'>;
    window: { from: string | null; to: string | null };
}

export interface MetricsRow {
    /** UTC day (`YYYY-MM-DD`). */
    period: string;
    repository: string;
    jobs: number;
    success: number;
    failed: number;
    cancelled: number;
    successRate: number;
    p50DurationMs: number | null;
    p95DurationMs: number | null;
    meanCostUsd: number | null;
}

const DEFAULT_DOCUMENT = 'platform default';
const SUCCEEDED = 'SUCCEEDED';
const FAILED = new Set(['FAILED', 'TIMED_OUT']);
const CANCELLED = 'CANCELLED';

const time = (value: string | null | undefined): number | null => {
    if (!value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const durationOf = (sample: HarnessJobSample): number | null => {
    const start = time(sample.startedAt);
    const end = time(sample.finishedAt);
    if (start === null || end === null || end < start) return null;
    return end - start;
};

/** Nearest-rank percentile: small samples resolve to an observed value, never an interpolation. */
const percentile = (sorted: readonly number[], p: number): number | null => {
    if (!sorted.length) return null;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[index] ?? null;
};

/** True median: the mean of the two middle values for an even sample. */
const median = (sorted: readonly number[]): number | null => {
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return sorted[middle] ?? null;
    return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

const mean = (values: readonly number[]): number | null =>
    values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1e6) / 1e6 : null;

const harnessKey = (sample: HarnessJobSample): { key: string; document: string; version: number | null; variant: string | null } => {
    const document = typeof sample.harnessDocument === 'string' && sample.harnessDocument.trim() ? sample.harnessDocument.trim() : DEFAULT_DOCUMENT;
    const version = typeof sample.harnessVersion === 'number' && Number.isInteger(sample.harnessVersion) && sample.harnessVersion > 0 ? sample.harnessVersion : null;
    const variant = typeof sample.harnessVariant === 'string' && sample.harnessVariant.trim() ? sample.harnessVariant.trim() : null;
    const key = `${document}${version === null ? '' : `@${version}`}${variant === null ? '' : `#${variant}`}`;
    return { key, document, version, variant };
};

const stats = (samples: readonly HarnessJobSample[]): Omit<HarnessGroup, 'key' | 'document' | 'version' | 'variant'> => {
    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;
    const durations: number[] = [];
    const costs: number[] = [];
    for (const sample of samples) {
        if (sample.state === SUCCEEDED) succeeded += 1;
        else if (FAILED.has(sample.state)) failed += 1;
        else if (sample.state === CANCELLED) cancelled += 1;
        const duration = durationOf(sample);
        if (duration !== null) durations.push(duration);
        if (typeof sample.costUsd === 'number' && Number.isFinite(sample.costUsd) && sample.costUsd >= 0) costs.push(sample.costUsd);
    }
    const sorted = [...durations].sort((left, right) => left - right);
    const decided = succeeded + failed;
    return {
        jobs: samples.length,
        finished: succeeded + failed + cancelled,
        succeeded,
        failed,
        cancelled,
        successRate: decided === 0 ? 0 : succeeded / decided,
        medianDurationMs: median(sorted),
        p95DurationMs: percentile(sorted, 0.95),
        meanCostUsd: mean(costs),
        costedJobs: costs.length,
    };
};

const windowOf = (samples: readonly HarnessJobSample[]): HarnessReport['window'] => {
    const times = samples.map((sample) => time(sample.createdAt)).filter((value): value is number => value !== null);
    if (!times.length) return { from: null, to: null };
    return { from: new Date(Math.min(...times)).toISOString(), to: new Date(Math.max(...times)).toISOString() };
};

export const buildHarnessReport = (samples: readonly HarnessJobSample[]): HarnessReport => {
    const groups = new Map<string, { meta: ReturnType<typeof harnessKey>; samples: HarnessJobSample[] }>();
    for (const sample of samples) {
        const meta = harnessKey(sample);
        const group = groups.get(meta.key) ?? { meta, samples: [] };
        group.samples.push(sample);
        groups.set(meta.key, group);
    }

    const rows: HarnessGroup[] = [...groups.values()]
        .map((group) => ({
            key: group.meta.key,
            document: group.meta.document,
            version: group.meta.version,
            variant: group.meta.variant,
            ...stats(group.samples),
        }))
        .sort((left, right) => right.jobs - left.jobs || left.key.localeCompare(right.key));

    return { groups: rows, totals: stats(samples), window: windowOf(samples) };
};

/** One row per UTC day and repository: what the quality page downloads. */
export const buildMetricsRows = (samples: readonly HarnessJobSample[]): MetricsRow[] => {
    const groups = new Map<string, HarnessJobSample[]>();
    for (const sample of samples) {
        const at = time(sample.createdAt);
        const day = at === null ? 'unknown' : new Date(at).toISOString().slice(0, 10);
        const key = `${day}\u0000${sample.repository}`;
        const group = groups.get(key) ?? [];
        group.push(sample);
        groups.set(key, group);
    }

    return [...groups.entries()]
        .map(([key, group]) => {
            const [period = 'unknown', repository = ''] = key.split('\u0000');
            const summary = stats(group);
            const durations = group.map(durationOf).filter((value): value is number => value !== null).sort((left, right) => left - right);
            return {
                period,
                repository,
                jobs: summary.jobs,
                success: summary.succeeded,
                failed: summary.failed,
                cancelled: summary.cancelled,
                successRate: summary.successRate,
                p50DurationMs: median(durations),
                p95DurationMs: percentile(durations, 0.95),
                meanCostUsd: summary.meanCostUsd,
            };
        })
        .sort((left, right) => left.period.localeCompare(right.period) || left.repository.localeCompare(right.repository));
};

const csvCell = (value: string | number | null): string => {
    if (value === null) return '';
    const text = String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const METRICS_CSV_HEADER = [
    'period',
    'repository',
    'jobs',
    'success',
    'failed',
    'cancelled',
    'success_rate',
    'p50_duration_ms',
    'p95_duration_ms',
    'mean_cost_usd',
] as const;

/** `\n` line endings, RFC 4180 quoting. A number keeps its decimal point; empty means "not reported". */
export const metricsCsv = (rows: readonly MetricsRow[]): string => {
    const lines = [METRICS_CSV_HEADER.join(',')];
    for (const row of rows) {
        lines.push(
            [
                row.period,
                row.repository,
                row.jobs,
                row.success,
                row.failed,
                row.cancelled,
                Number(row.successRate.toFixed(4)),
                row.p50DurationMs === null ? null : Math.round(row.p50DurationMs),
                row.p95DurationMs === null ? null : Math.round(row.p95DurationMs),
                row.meanCostUsd === null ? null : Number(row.meanCostUsd.toFixed(6)),
            ]
                .map(csvCell)
                .join(','),
        );
    }
    return `${lines.join('\n')}\n`;
};
