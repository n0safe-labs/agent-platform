import { z } from 'zod';
import { assignHarnessAb, type HarnessAbAssignment, type HarnessAbVariant } from './routing';

/** Stored harness experiments: two document versions, a deterministic split and the outcomes recorded against them. */
export const HARNESS_EXPERIMENT_KIND = 'harness-experiment';

export const harnessExperimentRefSchema = z.object({
    kind: z.string().trim().min(2).max(40).default('harness'),
    scope: z.string().trim().min(1).max(200),
    key: z.string().trim().min(1).max(120),
    version: z.coerce.number().int().min(1).optional(),
});
export type HarnessExperimentRef = z.infer<typeof harnessExperimentRefSchema>;

/**
 * Defaults keep an experiment useful without tuning: five outcomes per arm, a five-point success
 * improvement, and no more than 25% slower or more expensive than the control.
 */
export const harnessExperimentGuardrailsSchema = z.object({
    minSamplesPerVariant: z.number().int().min(1).max(10_000).default(5),
    /** Absolute success-rate improvement required, as a fraction (0.05 = five points). */
    minSuccessRateDelta: z.number().min(0).max(1).default(0.05),
    maxDurationRegressionPct: z.number().min(0).max(10_000).default(25),
    maxCostRegressionPct: z.number().min(0).max(10_000).default(25),
    /** When true, the candidate must also report eval scores and not lose to the control. */
    requireEvalScore: z.boolean().default(false),
});
export type HarnessExperimentGuardrails = z.infer<typeof harnessExperimentGuardrailsSchema>;
export type HarnessExperimentGuardrailsInput = z.input<typeof harnessExperimentGuardrailsSchema>;

export const harnessExperimentConfigSchema = z.object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).default(''),
    /** The current/baseline harness document. */
    control: harnessExperimentRefSchema,
    /** The document that receives the experiment's share of traffic. */
    candidate: harnessExperimentRefSchema,
    /** Share of jobs sent to the candidate, 0..100. */
    percentage: z.number().min(0).max(100).default(50),
    guardrails: harnessExperimentGuardrailsSchema.optional(),
});
export type HarnessExperimentConfigInput = z.input<typeof harnessExperimentConfigSchema>;

/** A parsed experiment always carries resolved guardrails. */
export interface HarnessExperimentConfig {
    name: string;
    description: string;
    control: HarnessExperimentRef;
    candidate: HarnessExperimentRef;
    percentage: number;
    guardrails: HarnessExperimentGuardrails;
}

export function parseHarnessExperimentConfig(input: unknown): HarnessExperimentConfig {
    const parsed = harnessExperimentConfigSchema.parse(input);
    return { ...parsed, guardrails: harnessExperimentGuardrailsSchema.parse(parsed.guardrails ?? {}) };
}

export const harnessExperimentOutcomeInputSchema = z.object({
    jobId: z.string().trim().min(1).max(200),
    success: z.boolean(),
    durationMs: z.number().nonnegative(),
    costUsd: z.number().nonnegative().default(0),
    /** 0..100; null means the run was not scored. */
    evalScore: z.number().min(0).max(100).nullable().default(null),
    /** ISO timestamp; the service fills it when the caller omits it. */
    at: z.string().trim().optional(),
});
export type HarnessExperimentOutcomeInput = z.input<typeof harnessExperimentOutcomeInputSchema>;

export const harnessExperimentOutcomeSchema = z.object({
    jobId: z.string(),
    success: z.boolean(),
    durationMs: z.number(),
    costUsd: z.number(),
    evalScore: z.number().nullable(),
    at: z.string(),
});
export type HarnessExperimentOutcome = z.infer<typeof harnessExperimentOutcomeSchema>;

export const harnessExperimentArmSchema = z.object({
    variant: z.enum(['control', 'candidate']),
    jobs: z.number().int(),
    successes: z.number().int(),
    /** 0..1. */
    successRate: z.number(),
    medianDurationMs: z.number().nullable(),
    medianCostUsd: z.number().nullable(),
    meanEvalScore: z.number().nullable(),
    evalSamples: z.number().int(),
    lastOutcomeAt: z.string().nullable(),
});
export type HarnessExperimentArm = z.infer<typeof harnessExperimentArmSchema>;

export const harnessExperimentGuardrailSchema = z.object({
    id: z.enum(['sample_size', 'success_rate', 'duration', 'cost', 'eval_score']),
    label: z.string(),
    ok: z.boolean(),
    detail: z.string(),
});
export type HarnessExperimentGuardrail = z.infer<typeof harnessExperimentGuardrailSchema>;

export const harnessExperimentReportSchema = z.object({
    experiment: z.object({ scope: z.string(), key: z.string(), name: z.string(), percentage: z.number() }),
    guardrails: harnessExperimentGuardrailsSchema,
    outcomes: z.number().int(),
    arms: z.object({ control: harnessExperimentArmSchema, candidate: harnessExperimentArmSchema }),
    delta: z.object({
        successRate: z.number(),
        durationMs: z.number().nullable(),
        costUsd: z.number().nullable(),
        evalScore: z.number().nullable(),
        durationRegressionPct: z.number().nullable(),
        costRegressionPct: z.number().nullable(),
    }),
    checks: z.array(harnessExperimentGuardrailSchema),
    sufficient: z.boolean(),
    winner: z.enum(['control', 'candidate', 'inconclusive']),
    reasons: z.array(z.string()),
});
export type HarnessExperimentReport = z.infer<typeof harnessExperimentReportSchema>;

function median(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function armStats(variant: HarnessAbVariant, outcomes: readonly HarnessExperimentOutcome[]): HarnessExperimentArm {
    const successes = outcomes.filter((outcome) => outcome.success).length;
    const scores = outcomes.flatMap((outcome) => (outcome.evalScore === null ? [] : [outcome.evalScore]));
    const durations = outcomes.map((outcome) => outcome.durationMs);
    const costs = outcomes.map((outcome) => outcome.costUsd);
    return {
        variant: variant === 'a' ? 'control' : 'candidate',
        jobs: outcomes.length,
        successes,
        successRate: outcomes.length === 0 ? 0 : successes / outcomes.length,
        medianDurationMs: median(durations),
        medianCostUsd: median(costs),
        meanEvalScore: scores.length === 0 ? null : scores.reduce((sum, score) => sum + score, 0) / scores.length,
        evalSamples: scores.length,
        lastOutcomeAt: outcomes.map((outcome) => outcome.at).sort().at(-1) ?? null,
    };
}

function regressionPct(control: number | null, candidate: number | null): number | null {
    if (control === null || candidate === null) return null;
    if (control === 0) return candidate === 0 ? 0 : null;
    return ((candidate - control) / control) * 100;
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;
const money = (value: number): string => `$${value.toFixed(4)}`;
const duration = (value: number): string => `${Math.round(value)} ms`;

/**
 * Deterministic assignment for one job. `a` is the control and `b` the candidate; the same job id
 * always lands on the same arm, so a retry never switches versions.
 */
export function assignHarnessExperiment(
    config: HarnessExperimentConfig,
    jobId: string,
): HarnessAbAssignment & { document: HarnessExperimentRef } {
    const assignment = assignHarnessAb(jobId, config.percentage);
    return { ...assignment, document: assignment.variant === 'b' ? config.candidate : config.control };
}

/** Compare both arms and decide whether the candidate may take over. Pure; no store is read. */
export function summarizeHarnessExperiment(
    config: HarnessExperimentConfig,
    outcomes: readonly HarnessExperimentStoredOutcome[],
): HarnessExperimentReport {
    const controlOutcomes = outcomes.filter((outcome) => outcome.variantForAssignment === 'a');
    const candidateOutcomes = outcomes.filter((outcome) => outcome.variantForAssignment === 'b');
    const control = armStats('a', controlOutcomes);
    const candidate = armStats('b', candidateOutcomes);
    const guardrails = config.guardrails;

    const successDelta = candidate.successRate - control.successRate;
    const durationRegression = regressionPct(control.medianDurationMs, candidate.medianDurationMs);
    const costRegression = regressionPct(control.medianCostUsd, candidate.medianCostUsd);
    const evalDelta =
        control.meanEvalScore === null || candidate.meanEvalScore === null ? null : candidate.meanEvalScore - control.meanEvalScore;

    const sampleOk = control.jobs >= guardrails.minSamplesPerVariant && candidate.jobs >= guardrails.minSamplesPerVariant;
    const successOk = successDelta >= guardrails.minSuccessRateDelta;
    const durationOk = durationRegression === null || durationRegression <= guardrails.maxDurationRegressionPct;
    const costOk = costRegression === null || costRegression <= guardrails.maxCostRegressionPct;
    const evalOk = !guardrails.requireEvalScore || (evalDelta !== null && evalDelta >= 0);

    const checks: HarnessExperimentGuardrail[] = [
        {
            id: 'sample_size',
            label: `At least ${guardrails.minSamplesPerVariant} outcomes per arm`,
            ok: sampleOk,
            detail: `control ${control.jobs}, candidate ${candidate.jobs}`,
        },
        {
            id: 'success_rate',
            label: `Candidate improves success by at least ${percent(guardrails.minSuccessRateDelta)}`,
            ok: successOk,
            detail: `control ${percent(control.successRate)}, candidate ${percent(candidate.successRate)} (${successDelta >= 0 ? '+' : ''}${percent(successDelta)})`,
        },
        {
            id: 'duration',
            label: `Candidate is at most ${guardrails.maxDurationRegressionPct}% slower`,
            ok: durationOk,
            detail:
                durationRegression === null
                    ? 'no comparable duration data'
                    : `${durationRegression >= 0 ? '+' : ''}${durationRegression.toFixed(1)}% (${control.medianDurationMs === null ? 'n/a' : duration(control.medianDurationMs)} → ${candidate.medianDurationMs === null ? 'n/a' : duration(candidate.medianDurationMs)})`,
        },
        {
            id: 'cost',
            label: `Candidate costs at most ${guardrails.maxCostRegressionPct}% more`,
            ok: costOk,
            detail:
                costRegression === null
                    ? 'no comparable cost data'
                    : `${costRegression >= 0 ? '+' : ''}${costRegression.toFixed(1)}% (${control.medianCostUsd === null ? 'n/a' : money(control.medianCostUsd)} → ${candidate.medianCostUsd === null ? 'n/a' : money(candidate.medianCostUsd)})`,
        },
    ];
    if (guardrails.requireEvalScore) {
        checks.push({
            id: 'eval_score',
            label: 'Candidate does not lose the eval score',
            ok: evalOk,
            detail: evalDelta === null ? 'eval score required but missing on an arm' : `${evalDelta >= 0 ? '+' : ''}${evalDelta.toFixed(1)} points`,
        });
    }

    const reasons = checks.filter((check) => !check.ok).map((check) => `${check.label}: ${check.detail}`);
    const sufficient = sampleOk;
    const winner: HarnessExperimentReport['winner'] = !sufficient ? 'inconclusive' : reasons.length === 0 ? 'candidate' : 'control';
    if (winner === 'candidate') {
        reasons.push(`candidate wins: success ${percent(candidate.successRate)} vs ${percent(control.successRate)}`);
    } else if (winner === 'control') {
        reasons.push('control keeps the traffic until every guardrail passes');
    } else {
        reasons.unshift('not enough recorded outcomes to compare the arms');
    }

    return {
        experiment: { scope: config.control.scope, key: '', name: config.name, percentage: config.percentage },
        guardrails,
        outcomes: outcomes.length,
        arms: { control, candidate },
        delta: {
            successRate: successDelta,
            durationMs:
                control.medianDurationMs === null || candidate.medianDurationMs === null
                    ? null
                    : candidate.medianDurationMs - control.medianDurationMs,
            costUsd:
                control.medianCostUsd === null || candidate.medianCostUsd === null ? null : candidate.medianCostUsd - control.medianCostUsd,
            evalScore: evalDelta,
            durationRegressionPct: durationRegression,
            costRegressionPct: costRegression,
        },
        checks,
        sufficient,
        winner,
        reasons,
    };
}

/** A stored outcome carries the arm it was assigned to, recomputed from the job id at every read. */
export interface HarnessExperimentStoredOutcome extends HarnessExperimentOutcome {
    variantForAssignment: HarnessAbVariant;
}

export function assignStoredOutcome(config: HarnessExperimentConfig, outcome: HarnessExperimentOutcome): HarnessExperimentStoredOutcome {
    return { ...outcome, variantForAssignment: assignHarnessExperiment(config, outcome.jobId).variant };
}
