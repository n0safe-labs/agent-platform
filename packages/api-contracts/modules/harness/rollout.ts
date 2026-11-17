import { z } from 'zod';
import { harnessAbBucket } from './routing';

/** Staged rollout persisted per project, with a deterministic fallback when a stage refuses or fails. */

export const HARNESS_ROLLOUT_KIND = 'harness-rollout';
export const HARNESS_ROLLOUT_STAGES = [5, 25, 100] as const;

export const HARNESS_ROLLOUT_STATES = ['active', 'paused', 'rolled_back', 'complete'] as const;
export type HarnessRolloutState = (typeof HARNESS_ROLLOUT_STATES)[number];

export const harnessRolloutHistorySchema = z.object({
    at: z.string(),
    stage: z.number(),
    action: z.enum(['created', 'advance', 'hold', 'fallback', 'pause', 'resume']),
    reason: z.string(),
});
export type HarnessRolloutHistoryEntry = z.infer<typeof harnessRolloutHistorySchema>;

export const harnessRolloutPlanSchema = z.object({
    project: z.string().trim().min(1).max(200),
    harnessKey: z.string().trim().min(1).max(120),
    /** Version rolled out; null means the harness's current version. */
    targetVersion: z.number().int().positive().nullable().default(null),
    stages: z.array(z.number().positive().max(100)).min(1).max(10).default([...HARNESS_ROLLOUT_STAGES]),
    stageIndex: z.number().int().nonnegative().default(0),
    state: z.enum(HARNESS_ROLLOUT_STATES).default('active'),
    policy: z
        .object({
            minSamples: z.number().int().positive().default(3),
            maxFailureRate: z.number().min(0).max(1).default(0.25),
            fallbackOnRefusal: z.boolean().default(true),
        })
        .default({ minSamples: 3, maxFailureRate: 0.25, fallbackOnRefusal: true }),
    history: z.array(harnessRolloutHistorySchema).default([]),
    updatedAt: z.string().default(''),
});
export type HarnessRolloutPlan = z.infer<typeof harnessRolloutPlanSchema>;
export type HarnessRolloutPlanInput = z.input<typeof harnessRolloutPlanSchema>;

export const harnessRolloutOutcomeSchema = z.object({
    status: z.enum(['succeeded', 'failed', 'cancelled']),
    /** True when the harness or the worker refused to run. */
    refused: z.boolean().default(false),
});
export type HarnessRolloutOutcome = z.infer<typeof harnessRolloutOutcomeSchema>;

export interface HarnessRolloutDecision {
    action: 'advance' | 'hold' | 'fallback';
    reason: string;
    /** The percentage currently receiving traffic. */
    percentage: number;
    samples: number;
    refusals: number;
    failureRate: number;
    nextPercentage: number | null;
    complete: boolean;
}

export const harnessRolloutDecisionSchema = z.object({
    action: z.enum(['advance', 'hold', 'fallback']),
    reason: z.string(),
    percentage: z.number(),
    samples: z.number().int(),
    refusals: z.number().int(),
    failureRate: z.number(),
    nextPercentage: z.number().nullable(),
    complete: z.boolean(),
});

const clampStage = (value: number): number => Math.min(100, Math.max(0, Math.round(value)));

/** Ascending percentages, deduplicated; the stage list never silently reorders. */
export function normalizeRolloutStages(stages: readonly number[] = HARNESS_ROLLOUT_STAGES): number[] {
    const normalized = [...new Set(stages.map(clampStage).filter((stage) => stage > 0))].sort((left, right) => left - right);
    return normalized.length > 0 ? normalized : [...HARNESS_ROLLOUT_STAGES];
}

/** Build a fresh plan; the first stage is active immediately. */
export function defaultHarnessRolloutPlan(input: HarnessRolloutPlanInput): HarnessRolloutPlan {
    const plan = harnessRolloutPlanSchema.parse({
        ...input,
        stages: normalizeRolloutStages(input.stages ?? HARNESS_ROLLOUT_STAGES),
        stageIndex: 0,
        state: 'active',
        updatedAt: input.updatedAt?.trim() || new Date().toISOString(),
    });
    return { ...plan, history: [...plan.history, { at: plan.updatedAt, stage: plan.stages[0]!, action: 'created', reason: `rollout starts at ${plan.stages[0]}%` }] };
}

/** Traffic share for the plan's current stage. Paused and rolled-back plans route nothing. */
export function rolloutPercentage(plan: HarnessRolloutPlan): number {
    if (plan.state === 'paused' || plan.state === 'rolled_back') return 0;
    return plan.stages[Math.min(plan.stageIndex, plan.stages.length - 1)] ?? 0;
}

/** Decide whether the current stage may advance, must hold for samples, or must fall back. Pure. */
export function evaluateHarnessRollout(plan: HarnessRolloutPlan, outcomes: readonly HarnessRolloutOutcome[]): HarnessRolloutDecision {
    const sampled = outcomes.filter((outcome) => outcome.status !== 'cancelled');
    const refusals = sampled.filter((outcome) => outcome.refused).length;
    const failed = sampled.filter((outcome) => outcome.status === 'failed').length;
    const failureRate = sampled.length === 0 ? 0 : failed / sampled.length;
    const percentage = rolloutPercentage(plan);
    const next = plan.stages[plan.stageIndex + 1] ?? null;

    if (plan.state === 'rolled_back' || plan.state === 'paused') {
        return { action: 'hold', reason: `rollout is ${plan.state.replace('_', ' ')}`, percentage, samples: sampled.length, refusals, failureRate, nextPercentage: null, complete: false };
    }
    if (plan.policy.fallbackOnRefusal && refusals > 0) {
        return {
            action: 'fallback',
            reason: `${refusals} refusal(s) in ${sampled.length} sample(s); routing back to 0%`,
            percentage,
            samples: sampled.length,
            refusals,
            failureRate,
            nextPercentage: null,
            complete: false,
        };
    }
    if (sampled.length < plan.policy.minSamples) {
        return {
            action: 'hold',
            reason: `${sampled.length}/${plan.policy.minSamples} sample(s) collected at ${percentage}%`,
            percentage,
            samples: sampled.length,
            refusals,
            failureRate,
            nextPercentage: next,
            complete: false,
        };
    }
    if (failureRate > plan.policy.maxFailureRate) {
        return {
            action: 'fallback',
            reason: `failure rate ${(failureRate * 100).toFixed(0)}% is above the ${(plan.policy.maxFailureRate * 100).toFixed(0)}% ceiling`,
            percentage,
            samples: sampled.length,
            refusals,
            failureRate,
            nextPercentage: null,
            complete: false,
        };
    }
    if (next === null) {
        return {
            action: 'advance',
            reason: `all stages passed; the rollout is complete at ${percentage}%`,
            percentage,
            samples: sampled.length,
            refusals,
            failureRate,
            nextPercentage: null,
            complete: true,
        };
    }
    return {
        action: 'advance',
        reason: `${sampled.length} sample(s), ${(failureRate * 100).toFixed(0)}% failures; moving to ${next}%`,
        percentage,
        samples: sampled.length,
        refusals,
        failureRate,
        nextPercentage: next,
        complete: false,
    };
}

/** How the executor routes one job through a stored plan. Deterministic on the job id. */
export interface HarnessRolloutAdmission {
    /** False when the job lands outside the stage and there is no previous version to route it to. */
    admitted: boolean;
    percentage: number;
    targetVersion: number | null;
    previousVersion: number | null;
    /** The version the job must run: the target, the previous version, or null when refused. */
    version: number | null;
    reason: string;
}

export const harnessRolloutEnforcementSchema = z.object({
    enforced: z.boolean(),
    mechanism: z.enum(['executor-version-routing', 'none']),
    percentage: z.number(),
    targetVersion: z.number().int().positive().nullable(),
    previousVersion: z.number().int().positive().nullable(),
    reason: z.string(),
});

/** What the Studio may claim about a plan: the executor route, or nothing. */
export interface HarnessRolloutEnforcement {
    enforced: boolean;
    mechanism: 'executor-version-routing' | 'none';
    percentage: number;
    targetVersion: number | null;
    previousVersion: number | null;
    reason: string;
}

/**
 * Route a job to the plan's target version or to the version before it. The bucket is the FNV-1a
 * used by A/B and canary, so a retry keeps its version. Pure.
 */
export function harnessRolloutAdmission(plan: HarnessRolloutPlan, jobId: string, latestVersion: number | null): HarnessRolloutAdmission {
    const percentage = rolloutPercentage(plan);
    const targetVersion = plan.targetVersion ?? latestVersion;
    const previousVersion = targetVersion !== null && targetVersion > 1 ? targetVersion - 1 : null;
    const bucket = harnessAbBucket(jobId);
    if (targetVersion === null) {
        return { admitted: false, percentage, targetVersion, previousVersion, version: null, reason: 'the plan names no target version and the harness has no stored version' };
    }
    if (bucket < percentage) {
        return { admitted: true, percentage, targetVersion, previousVersion, version: targetVersion, reason: `bucket ${bucket} is inside ${percentage}%; running v${targetVersion}` };
    }
    if (previousVersion === null) {
        return { admitted: false, percentage, targetVersion, previousVersion, version: null, reason: `bucket ${bucket} is outside ${percentage}% and v${targetVersion} has no previous version; the job is refused` };
    }
    return { admitted: false, percentage, targetVersion, previousVersion, version: previousVersion, reason: `bucket ${bucket} is outside ${percentage}%; running previous v${previousVersion}` };
}

/** The Studio label: the executor enforces a stored plan by routing each job id to a version. Pure. */
export function harnessRolloutEnforcement(plan: HarnessRolloutPlan | null, latestVersion: number | null): HarnessRolloutEnforcement {
    if (!plan) {
        return { enforced: false, mechanism: 'none', percentage: 0, targetVersion: null, previousVersion: null, reason: 'no rollout plan is stored; every job runs the current version' };
    }
    const percentage = rolloutPercentage(plan);
    const targetVersion = plan.targetVersion ?? latestVersion;
    const previousVersion = targetVersion !== null && targetVersion > 1 ? targetVersion - 1 : null;
    return {
        enforced: true,
        mechanism: 'executor-version-routing',
        percentage,
        targetVersion,
        previousVersion,
        reason:
            previousVersion === null
                ? `the executor admits ${percentage}% of job ids to the target; the rest are refused because there is no previous version`
                : `the executor routes ${percentage}% of job ids to the target and the rest to v${previousVersion}`,
    };
}

/** Apply a decision to the plan and append the history entry. Pure. */
export function applyHarnessRolloutDecision(plan: HarnessRolloutPlan, decision: HarnessRolloutDecision, at: string): HarnessRolloutPlan {
    const history = [...plan.history, { at, stage: decision.percentage, action: decision.action, reason: decision.reason }];
    if (decision.action === 'fallback') return { ...plan, state: 'rolled_back', stageIndex: 0, history, updatedAt: at };
    if (decision.action === 'hold') return { ...plan, history, updatedAt: at };
    if (decision.complete) return { ...plan, state: 'complete', stageIndex: plan.stages.length - 1, history, updatedAt: at };
    return { ...plan, state: 'active', stageIndex: Math.min(plan.stageIndex + 1, plan.stages.length - 1), history, updatedAt: at };
}
