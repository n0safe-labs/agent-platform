import { z } from 'zod';

/** One recorded harness run. The audit aggregates these documents per project and harness. */
export const HARNESS_RUN_KIND = 'harness-run';
/** One document per project + harness holding its recent run records. */
export const HARNESS_USAGE_KIND = 'harness-usage';
export const HARNESS_USAGE_RECORD_LIMIT = 2000;

export const harnessPhaseRunUsageSchema = z.object({
    phaseId: z.string().trim().min(1).max(64),
    durationMs: z.number().nonnegative().nullable().default(null),
    costUsd: z.number().nonnegative().nullable().default(null),
    tokens: z.number().nonnegative().nullable().default(null),
});
export type HarnessPhaseRunUsage = z.infer<typeof harnessPhaseRunUsageSchema>;

export const harnessRunRecordSchema = z.object({
    project: z.string().trim().min(1).max(200),
    harnessKey: z.string().trim().min(1).max(120),
    harnessVersion: z.number().int().positive().nullable().default(null),
    jobId: z.string().trim().min(1).max(200),
    status: z.enum(['succeeded', 'failed', 'cancelled']),
    durationMs: z.number().nonnegative().nullable().default(null),
    costUsd: z.number().nonnegative().nullable().default(null),
    evalScore: z.number().min(0).max(100).nullable().default(null),
    variant: z.enum(['a', 'b']).nullable().default(null),
    experiment: z.string().nullable().default(null),
    /** Per-phase measurements when the caller reports them; empty means only the run totals are known. */
    phases: z.array(harnessPhaseRunUsageSchema).max(100).default([]),
    at: z.string().trim().min(1),
});
export type HarnessRunRecord = z.infer<typeof harnessRunRecordSchema>;
export type HarnessRunRecordInput = z.input<typeof harnessRunRecordSchema>;

export const harnessUsagePhaseMedianSchema = z.object({
    phaseId: z.string(),
    jobs: z.number().int(),
    medianDurationMs: z.number().nullable(),
    medianCostUsd: z.number().nullable(),
    medianTokens: z.number().nullable(),
});
export type HarnessUsagePhaseMedian = z.infer<typeof harnessUsagePhaseMedianSchema>;

export const harnessUsageRowSchema = z.object({
    project: z.string(),
    harnessKey: z.string(),
    jobs: z.number().int(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    cancelled: z.number().int(),
    /** succeeded / jobs, 0..1. */
    successRate: z.number(),
    medianDurationMs: z.number().nullable(),
    medianCostUsd: z.number().nullable(),
    totalCostUsd: z.number(),
    meanEvalScore: z.number().nullable(),
    lastUsedAt: z.string().nullable(),
    /** Recorded medians per phase, empty until a caller reports phase measurements. */
    phaseMedians: z.array(harnessUsagePhaseMedianSchema),
});
export type HarnessUsageRow = z.infer<typeof harnessUsageRowSchema>;

export const harnessUsageReportSchema = z.object({
    rows: z.array(harnessUsageRowSchema),
    totals: z.object({
        projects: z.number().int(),
        harnesses: z.number().int(),
        jobs: z.number().int(),
        succeeded: z.number().int(),
        failed: z.number().int(),
        cancelled: z.number().int(),
        successRate: z.number(),
        medianDurationMs: z.number().nullable(),
        totalCostUsd: z.number(),
    }),
});
export type HarnessUsageReport = z.infer<typeof harnessUsageReportSchema>;

function median(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Per project + harness: jobs, outcomes, medians and the most recent run. Pure. */
export function summarizeHarnessUsage(records: readonly HarnessRunRecord[]): HarnessUsageReport {
    const groups = new Map<string, HarnessRunRecord[]>();
    for (const record of records) {
        const id = `${record.project}\u0000${record.harnessKey}`;
        groups.set(id, [...(groups.get(id) ?? []), record]);
    }

    const rows: HarnessUsageRow[] = [...groups.values()].map((group) => {
        const first = group[0]!;
        const succeeded = group.filter((record) => record.status === 'succeeded').length;
        const failed = group.filter((record) => record.status === 'failed').length;
        const cancelled = group.filter((record) => record.status === 'cancelled').length;
        const scores = group.flatMap((record) => (record.evalScore === null ? [] : [record.evalScore]));
        const byPhase = new Map<string, HarnessPhaseRunUsage[]>();
        for (const record of group) {
            for (const phase of record.phases) byPhase.set(phase.phaseId, [...(byPhase.get(phase.phaseId) ?? []), phase]);
        }
        const phaseMedians = [...byPhase.entries()]
            .map(([phaseId, phases]) => ({
                phaseId,
                jobs: phases.length,
                medianDurationMs: median(phases.flatMap((phase) => (phase.durationMs === null ? [] : [phase.durationMs]))),
                medianCostUsd: median(phases.flatMap((phase) => (phase.costUsd === null ? [] : [phase.costUsd]))),
                medianTokens: median(phases.flatMap((phase) => (phase.tokens === null ? [] : [phase.tokens]))),
            }))
            .sort((left, right) => left.phaseId.localeCompare(right.phaseId));
        return {
            project: first.project,
            harnessKey: first.harnessKey,
            jobs: group.length,
            succeeded,
            failed,
            cancelled,
            successRate: group.length === 0 ? 0 : succeeded / group.length,
            medianDurationMs: median(group.flatMap((record) => (record.durationMs === null ? [] : [record.durationMs]))),
            medianCostUsd: median(group.flatMap((record) => (record.costUsd === null ? [] : [record.costUsd]))),
            totalCostUsd: group.reduce((sum, record) => sum + (record.costUsd ?? 0), 0),
            meanEvalScore: scores.length === 0 ? null : scores.reduce((sum, score) => sum + score, 0) / scores.length,
            lastUsedAt: group.map((record) => record.at).sort().at(-1) ?? null,
            phaseMedians,
        };
    });
    rows.sort((left, right) => right.jobs - left.jobs || left.harnessKey.localeCompare(right.harnessKey));

    const succeeded = rows.reduce((sum, row) => sum + row.succeeded, 0);
    const jobs = rows.reduce((sum, row) => sum + row.jobs, 0);
    const durations = records.flatMap((record) => (record.durationMs === null ? [] : [record.durationMs]));
    return {
        rows,
        totals: {
            projects: new Set(rows.map((row) => row.project)).size,
            harnesses: rows.length,
            jobs,
            succeeded,
            failed: rows.reduce((sum, row) => sum + row.failed, 0),
            cancelled: rows.reduce((sum, row) => sum + row.cancelled, 0),
            successRate: jobs === 0 ? 0 : succeeded / jobs,
            medianDurationMs: median(durations),
            totalCostUsd: rows.reduce((sum, row) => sum + row.totalCostUsd, 0),
        },
    };
}

const csvCell = (value: string | number | null): string => (value === null ? '' : `"${String(value).replaceAll('"', '""')}"`);

/** Keep the newest records so one document stays under the store's size limit. */
export function appendHarnessRunRecord(
    records: readonly HarnessRunRecord[],
    record: HarnessRunRecord,
    limit = HARNESS_USAGE_RECORD_LIMIT,
): HarnessRunRecord[] {
    return [...records, record].slice(-Math.max(1, limit));
}

/** The audit table as CSV; stable column order so the export can be diffed. */
export function harnessUsageCsv(rows: readonly HarnessUsageRow[]): string {
    const header = [
        'project',
        'harness',
        'jobs',
        'succeeded',
        'failed',
        'cancelled',
        'success_rate',
        'median_duration_ms',
        'median_cost_usd',
        'total_cost_usd',
        'last_used_at',
    ];
    const lines = rows.map((row) =>
        [
            csvCell(row.project),
            csvCell(row.harnessKey),
            csvCell(row.jobs),
            csvCell(row.succeeded),
            csvCell(row.failed),
            csvCell(row.cancelled),
            csvCell(`${(row.successRate * 100).toFixed(1)}%`),
            csvCell(row.medianDurationMs === null ? null : Math.round(row.medianDurationMs)),
            csvCell(row.medianCostUsd === null ? null : row.medianCostUsd.toFixed(4)),
            csvCell(row.totalCostUsd.toFixed(4)),
            csvCell(row.lastUsedAt),
        ].join(','),
    );
    return [header.join(','), ...lines].join('\n');
}
