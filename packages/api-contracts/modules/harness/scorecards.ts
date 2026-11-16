import { z } from 'zod';
import type { HarnessUsageReport, HarnessUsageRow } from './usage';

/** Cross-project harness scorecards: success, cost, latency and health on one comparable scale. */

export const harnessScorecardRowSchema = z.object({
    project: z.string(),
    harnessKey: z.string(),
    jobs: z.number().int(),
    successRate: z.number(),
    medianDurationMs: z.number().nullable(),
    medianCostUsd: z.number().nullable(),
    totalCostUsd: z.number(),
    healthScore: z.number().nullable(),
    healthGrade: z.enum(['healthy', 'fair', 'at_risk', 'critical']).nullable(),
    lint: z.object({ errors: z.number().int(), warnings: z.number().int() }),
    /** 0..100 weighted blend of success, health, cost and latency. */
    composite: z.number(),
    grade: z.enum(['healthy', 'fair', 'at_risk', 'critical']),
    rank: z.number().int(),
    notes: z.array(z.string()),
});
export type HarnessScorecardRow = z.infer<typeof harnessScorecardRowSchema>;

export const harnessScorecardsSchema = z.object({
    rows: z.array(harnessScorecardRowSchema),
    totals: z.object({
        projects: z.number().int(),
        harnesses: z.number().int(),
        jobs: z.number().int(),
        successRate: z.number(),
        medianCostUsd: z.number().nullable(),
        medianDurationMs: z.number().nullable(),
        averageComposite: z.number(),
    }),
    best: harnessScorecardRowSchema.nullable(),
    cheapest: harnessScorecardRowSchema.nullable(),
    fastest: harnessScorecardRowSchema.nullable(),
    notes: z.array(z.string()),
});
export type HarnessScorecards = z.infer<typeof harnessScorecardsSchema>;

export interface HarnessHealthSnapshot {
    project: string;
    harnessKey: string;
    score: number;
    grade: 'healthy' | 'fair' | 'at_risk' | 'critical';
    errors: number;
    warnings: number;
}

const clamp = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

const gradeOf = (score: number): HarnessScorecardRow['grade'] => (score >= 85 ? 'healthy' : score >= 65 ? 'fair' : score >= 40 ? 'at_risk' : 'critical');

/** Lower is better; normalize inside the observed range so one extreme run does not dominate. */
function inverseScore(value: number | null, values: readonly (number | null)[]): number {
    if (value === null) return 50;
    const present = values.filter((candidate): candidate is number => candidate !== null);
    if (present.length <= 1) return 100;
    const min = Math.min(...present);
    const max = Math.max(...present);
    if (max === min) return 100;
    return clamp(100 - ((value - min) / (max - min)) * 100);
}

/** Blend per-harness usage with its health snapshot. Missing health is neutral (50), never fatal. Pure. */
export function buildHarnessScorecards(usage: Pick<HarnessUsageReport, 'rows'>, health: readonly HarnessHealthSnapshot[]): HarnessScorecards {
    const notes: string[] = [];
    const healthByKey = new Map(health.map((entry) => [`${entry.project}\u0000${entry.harnessKey}`, entry]));
    const costs = usage.rows.map((row) => row.medianCostUsd);
    const durations = usage.rows.map((row) => row.medianDurationMs);

    const rows: HarnessScorecardRow[] = usage.rows.map((row: HarnessUsageRow) => {
        const snapshot = healthByKey.get(`${row.project}\u0000${row.harnessKey}`) ?? null;
        if (!snapshot) notes.push(`No health snapshot for ${row.project}/${row.harnessKey}; its health is neutral.`);
        const costScore = inverseScore(row.medianCostUsd, costs);
        const latencyScore = inverseScore(row.medianDurationMs, durations);
        const successScore = clamp(row.successRate * 100);
        const healthScore = snapshot ? clamp(snapshot.score) : null;
        const composite = clamp(successScore * 0.45 + (healthScore ?? 50) * 0.3 + costScore * 0.15 + latencyScore * 0.1);
        const rowNotes: string[] = [];
        if (row.jobs === 0) rowNotes.push('no runs');
        if (snapshot && snapshot.errors > 0) rowNotes.push(`${snapshot.errors} lint error(s)`);
        if (row.medianCostUsd === null) rowNotes.push('no cost recorded');
        if (row.medianDurationMs === null) rowNotes.push('no duration recorded');
        return {
            project: row.project,
            harnessKey: row.harnessKey,
            jobs: row.jobs,
            successRate: row.successRate,
            medianDurationMs: row.medianDurationMs,
            medianCostUsd: row.medianCostUsd,
            totalCostUsd: row.totalCostUsd,
            healthScore,
            healthGrade: snapshot?.grade ?? null,
            lint: { errors: snapshot?.errors ?? 0, warnings: snapshot?.warnings ?? 0 },
            composite,
            grade: gradeOf(composite),
            rank: 0,
            notes: rowNotes,
        };
    });

    rows.sort((left, right) => right.composite - left.composite || left.project.localeCompare(right.project) || left.harnessKey.localeCompare(right.harnessKey));
    rows.forEach((row, index) => {
        row.rank = index + 1;
    });

    const withCost = rows.filter((row) => row.medianCostUsd !== null);
    const withDuration = rows.filter((row) => row.medianDurationMs !== null);
    const jobs = rows.reduce((sum, row) => sum + row.jobs, 0);
    const succeeded = usage.rows.reduce((sum, row) => sum + row.succeeded, 0);
    const median = (values: readonly number[]): number | null => {
        if (values.length === 0) return null;
        const sorted = [...values].sort((left, right) => left - right);
        const middle = Math.floor(sorted.length / 2);
        return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
    };

    return {
        rows,
        totals: {
            projects: new Set(rows.map((row) => row.project)).size,
            harnesses: rows.length,
            jobs,
            successRate: jobs === 0 ? 0 : succeeded / jobs,
            medianCostUsd: median(withCost.map((row) => row.medianCostUsd!)),
            medianDurationMs: median(withDuration.map((row) => row.medianDurationMs!)),
            averageComposite: rows.length === 0 ? 0 : Math.round(rows.reduce((sum, row) => sum + row.composite, 0) / rows.length),
        },
        best: rows[0] ?? null,
        cheapest: withCost.length === 0 ? null : [...withCost].sort((left, right) => left.medianCostUsd! - right.medianCostUsd!)[0]!,
        fastest: withDuration.length === 0 ? null : [...withDuration].sort((left, right) => left.medianDurationMs! - right.medianDurationMs!)[0]!,
        notes: [...new Set(notes)],
    };
}

const csvCell = (value: string | number | null): string => (value === null ? '' : `"${String(value).replaceAll('"', '""')}"`);

/** Stable column order so two exports diff cleanly. */
export function harnessScorecardsCsv(scorecards: HarnessScorecards): string {
    const header = [
        'rank',
        'project',
        'harness',
        'jobs',
        'success_rate',
        'median_cost_usd',
        'median_duration_ms',
        'health',
        'health_grade',
        'composite',
        'grade',
        'lint_errors',
        'lint_warnings',
    ];
    const lines = scorecards.rows.map((row) =>
        [
            csvCell(row.rank),
            csvCell(row.project),
            csvCell(row.harnessKey),
            csvCell(row.jobs),
            csvCell(`${(row.successRate * 100).toFixed(1)}%`),
            csvCell(row.medianCostUsd === null ? null : row.medianCostUsd.toFixed(4)),
            csvCell(row.medianDurationMs === null ? null : Math.round(row.medianDurationMs)),
            csvCell(row.healthScore),
            csvCell(row.healthGrade),
            csvCell(row.composite),
            csvCell(row.grade),
            csvCell(row.lint.errors),
            csvCell(row.lint.warnings),
        ].join(','),
    );
    return [header.join(','), ...lines].join('\n');
}
