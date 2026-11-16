/**
 * Batch math for a multi-job selection: success rate, duration, cost and the failures several runs share, plus CSV.
 * Pure so the arithmetic and the export are tested without the API.
 */
import { FAILURE_LABEL, TERMINAL_STATES } from './format';
import { csvCell, type JobListRow } from './job-list';

export type CostMap = Readonly<Record<string, number | null | undefined>>;

export type BatchFailure = { key: string; label: string; count: number };

export type BatchAggregate = {
    total: number;
    finished: number;
    succeeded: number;
    failed: number;
    running: number;
    /** Over finished jobs only; 0 when nothing has finished. */
    successRate: number;
    averageDurationMs: number | null;
    medianDurationMs: number | null;
    totalCostUsd: number;
    pricedJobs: number;
    unpricedJobs: number;
    commonFailures: BatchFailure[];
};

const FAILED_STATES = ['FAILED', 'TIMED_OUT', 'CANCELLED'];
const isFinished = (state: string) => TERMINAL_STATES.includes(state);
const isFailed = (state: string) => FAILED_STATES.includes(state);

const median = (values: number[]): number | null => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
};

export function aggregateJobs(rows: readonly JobListRow[], costs: CostMap = {}): BatchAggregate {
    const durations = rows.flatMap((row) => (typeof row.durationMs === 'number' && row.durationMs >= 0 ? [row.durationMs] : []));
    const failures = new Map<string, BatchFailure>();
    let succeeded = 0;
    let failed = 0;
    let finished = 0;
    let totalCostUsd = 0;
    let pricedJobs = 0;
    let unpricedJobs = 0;

    for (const row of rows) {
        const done = isFinished(row.state);
        if (done) finished += 1;
        if (row.state === 'SUCCEEDED') succeeded += 1;
        if (isFailed(row.state)) {
            failed += 1;
            const key = row.failureKind || row.state;
            const entry = failures.get(key) ?? { key, label: FAILURE_LABEL[row.failureKind ?? ''] ?? (row.state === 'CANCELLED' ? 'Cancelled' : row.state), count: 0 };
            entry.count += 1;
            failures.set(key, entry);
        }
        const cost = costs[row.id];
        if (typeof cost === 'number' && Number.isFinite(cost)) {
            totalCostUsd += cost;
            pricedJobs += 1;
        } else {
            unpricedJobs += 1;
        }
    }

    return {
        total: rows.length,
        finished,
        succeeded,
        failed,
        running: rows.length - finished,
        successRate: finished ? succeeded / finished : 0,
        averageDurationMs: durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null,
        medianDurationMs: median(durations),
        totalCostUsd,
        pricedJobs,
        unpricedJobs,
        commonFailures: [...failures.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    };
}

/** One row per selected job, with its cost, so a spreadsheet can pivot the same numbers the dashboard shows. */
export function batchCsv(rows: readonly JobListRow[], costs: CostMap = {}, origin = ''): string {
    const header = ['id', 'state', 'repository', 'issue', 'title', 'role', 'duration_ms', 'failure_kind', 'cost_usd', 'link'];
    const line = (row: JobListRow) => {
        const cost = costs[row.id];
        return [
            row.id,
            row.state,
            row.repositoryFullName,
            row.sourceRef,
            row.issueTitle,
            row.role,
            row.durationMs,
            row.failureKind,
            typeof cost === 'number' && Number.isFinite(cost) ? cost : '',
            origin ? `${origin}/jobs/${row.id}` : `/jobs/${row.id}`,
        ]
            .map((value) => csvCell(value))
            .join(',');
    };
    return [header.join(','), ...rows.map(line)].join('\n');
}
