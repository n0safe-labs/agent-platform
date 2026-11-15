import type {
    EvalRegressionReport,
    GoldenCase,
    GoldenCaseOutput,
    GoldenCheck,
    GoldenSuiteResult,
} from '@/modules/agent-jobs/telemetry/golden-eval';
import type { VersionTags } from '@/modules/agent-jobs/telemetry/versions';

export type { EvalRegressionReport, GoldenCase, GoldenCaseOutput, GoldenCheck, GoldenSuiteResult, VersionTags };

export const EVAL_SUITE_KIND = 'eval-suite';
export const EVAL_CASE_KIND = 'eval-case';
export const EXPERIMENT_KIND = 'experiment';
export const EVAL_RUN_KIND = 'eval-run';

/** A suite references case documents by key; a case carries the declarative checks. */
export interface EvalSuiteDefinition {
    name?: string;
    description?: string;
    cases: string[];
    /** Run key compared when `recordRun` does not name one. */
    baselineRunKey?: string | null;
}

export interface EvalCaseDefinition {
    name?: string;
    prompt?: string;
    /** Kept with the case for the job prompt; never interpreted by the scorer. */
    input?: unknown;
    checks: GoldenCheck[];
    /** Weight of this case inside the suite score. Defaults to 1. */
    weight?: number;
    /** Minimum weighted check score to pass. Defaults to 1. */
    minScore?: number;
    versions?: VersionTags;
}

export interface EvalSuiteView extends EvalSuiteDefinition {
    key: string;
    scope: string;
    version: number;
    updatedAt: string;
}

export interface EvalCaseView extends EvalCaseDefinition {
    key: string;
    scope: string;
    version: number;
    updatedAt: string;
}

export interface SuiteValidation {
    suiteKey: string;
    /** True when nothing would make scoring fail; warnings alone keep it valid. */
    ok: boolean;
    missingCases: string[];
    duplicateCases: string[];
    invalidChecks: Array<{ caseKey: string; problem: string }>;
    warnings: Array<{ caseKey: string; warning: string }>;
}

export interface EvalRunDefinition {
    suiteKey: string;
    /** Set when the run covers one case (a case job), not the whole suite. */
    caseKey?: string | null;
    jobId: string | null;
    experimentKey: string | null;
    variant: string | null;
    harness: string | null;
    model: string | null;
    outputs: Record<string, GoldenCaseOutput>;
    summary: GoldenSuiteResult;
    regression: EvalRegressionReport | null;
}

export interface EvalRunView extends EvalRunDefinition {
    key: string;
    scope: string;
    version: number;
    updatedAt: string;
}

export interface ExperimentVariantDefinition {
    name: string;
    /** Passed to the agent job as `agentProvider`. */
    harness: string;
    /** Passed to the agent job as `agentModel`. */
    model?: string | null;
    /** Relative traffic share. Defaults to 1; 0 disables the variant. */
    weight?: number;
}

export interface ExperimentGuardrails {
    /** Minimum mean suite score per variant. */
    minScore?: number;
    /** Minimum passed cases / total cases per variant. */
    minPassRate?: number;
    /** Maximum failed cases in total. */
    maxFailedCases?: number;
    /** Maximum mean cost per run. */
    maxAvgCost?: number;
    /** Maximum mean duration per run, in milliseconds. */
    maxAvgDurationMs?: number;
    /** Allowed drop below the baseline variant's mean score. Requires `baselineVariant`. */
    maxScoreDrop?: number;
}

export interface ExperimentDefinition {
    name?: string;
    description?: string;
    suiteKey?: string | null;
    variants: ExperimentVariantDefinition[];
    baselineVariant?: string | null;
    guardrails?: ExperimentGuardrails | null;
}

export interface ExperimentView extends ExperimentDefinition {
    key: string;
    scope: string;
    version: number;
    updatedAt: string;
}

export interface ExperimentAssignment {
    experimentKey: string;
    jobId: string;
    variant: ExperimentVariantDefinition;
}

export interface VariantMetrics {
    variant: string;
    harness: string;
    model: string | null;
    runs: number;
    cases: number;
    passed: number;
    failed: number;
    passRate: number;
    /** Mean suite score across the variant's runs. */
    score: number;
    avgCost: number;
    avgDurationMs: number;
    guardrails: { passed: boolean; violations: string[] };
}

export interface ExperimentReport {
    experimentKey: string;
    variants: VariantMetrics[];
    winner: string | null;
    reason: string;
}

export interface RecordRunInput {
    scope?: string;
    /** Run document key; defaults to the job id, then a generated key. */
    key?: string;
    suiteKey: string;
    /** Score only this case, for a run produced by one case job. */
    caseKey?: string | null;
    jobId?: string | null;
    experimentKey?: string | null;
    variant?: string | null;
    harness?: string | null;
    model?: string | null;
    outputs: Record<string, GoldenCaseOutput>;
    baselineRunKey?: string | null;
}

export interface EvalJobTarget {
    repositoryFullName: string;
    sourcePlugin: string;
    codePlugin?: string;
    sourceScope?: string | null;
    issueNumber?: number;
    issueTitle?: string | null;
    baseRef?: string | null;
    /** Added after the case prompt, so a case can be run against one repository or task. */
    prompt?: string | null;
    timeoutSeconds?: number | null;
}

export interface RunCaseInput {
    scope?: string;
    suiteKey: string;
    caseKey: string;
    harness: string;
    model?: string | null;
    variant?: string | null;
    experimentKey?: string | null;
    /** Assignment id; also makes the created job idempotent. */
    jobId?: string | null;
    target: EvalJobTarget;
}

export interface RunCaseHandle {
    jobId: string;
    created: boolean;
    suiteKey: string;
    caseKey: string;
    harness: string;
    model: string | null;
    variant: string | null;
    checks: GoldenCheck[];
    prompt: string;
}

export interface RunExperimentCaseInput {
    scope?: string;
    experimentKey: string;
    caseKey: string;
    /** Stable assignment id, usually the parent job id. */
    jobId: string;
    target: EvalJobTarget;
}

export interface EvalRunRef {
    scope?: string;
    key: string;
}

export interface RunSuiteInput {
    scope?: string;
    suiteKey: string;
    harness: string;
    model?: string | null;
    target: EvalJobTarget;
}

export interface SuiteRunHandle {
    suiteKey: string;
    scope: string;
    jobs: Array<{ caseKey: string; jobId: string; created: boolean }>;
    skipped: Array<{ caseKey: string; reason: string }>;
}

/**
 * Validators are pure and return a human-readable problem (or null). They keep
 * versioned JSON honest without coupling the validation rules to Nest.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const optionalString = (value: unknown, field: string): string | null => {
    if (value === undefined || value === null) return null;
    return typeof value === 'string' ? null : `${field} must be a string`;
};

const optionalNumber = (value: unknown, field: string, max?: number): string | null => {
    if (value === undefined || value === null) return null;
    if (!finiteNumber(value) || value < 0) return `${field} must be a non-negative number`;
    if (max !== undefined && value > max) return `${field} must be at most ${max}`;
    return null;
};

export const suiteProblem = (value: unknown): string | null => {
    if (!isRecord(value)) return 'an eval suite must be an object';
    if (!Array.isArray(value.cases) || value.cases.length === 0) return 'cases must be a non-empty array';
    const seen = new Set<string>();
    for (const key of value.cases) {
        if (!nonEmptyString(key)) return 'every case key must be a non-empty string';
        if (seen.has(key)) return `case "${key}" is listed twice`;
        seen.add(key);
    }
    return optionalString(value.name, 'name') ?? optionalString(value.description, 'description') ?? optionalString(value.baselineRunKey, 'baselineRunKey');
};

const CHECK_TYPES = new Set(['equals', 'contains', 'regex', 'exists', 'number']);

export const caseProblem = (value: unknown): string | null => {
    if (!isRecord(value)) return 'an eval case must be an object';
    if (!Array.isArray(value.checks) || value.checks.length === 0) return 'checks must be a non-empty array';
    for (const [index, check] of value.checks.entries()) {
        if (!isRecord(check) || !CHECK_TYPES.has(String(check.type))) return `check ${index} has an unknown type`;
        const weight = optionalNumber(check.weight, `check ${index} weight`);
        if (weight) return weight;
    }
    return (
        optionalString(value.name, 'name') ??
        optionalString(value.prompt, 'prompt') ??
        optionalNumber(value.weight, 'weight') ??
        optionalNumber(value.minScore, 'minScore', 1)
    );
};

export const experimentProblem = (value: unknown): string | null => {
    if (!isRecord(value)) return 'an experiment must be an object';
    if (!Array.isArray(value.variants) || value.variants.length === 0) return 'variants must be a non-empty array';
    const names = new Set<string>();
    let totalWeight = 0;
    for (const [index, variant] of value.variants.entries()) {
        if (!isRecord(variant)) return `variant ${index} must be an object`;
        if (!nonEmptyString(variant.name)) return `variant ${index} needs a name`;
        if (!nonEmptyString(variant.harness)) return `variant "${variant.name}" needs a harness`;
        if (names.has(variant.name)) return `variant "${variant.name}" is listed twice`;
        names.add(variant.name);
        const problem = optionalString(variant.model, `variant "${variant.name}" model`) ?? optionalNumber(variant.weight, `variant "${variant.name}" weight`);
        if (problem) return problem;
        totalWeight += variant.weight === undefined ? 1 : (variant.weight as number);
    }
    if (totalWeight <= 0) return 'the variant weights must allow at least one variant';
    const base = optionalString(value.name, 'name') ?? optionalString(value.description, 'description') ?? optionalString(value.suiteKey, 'suiteKey');
    if (base) return base;
    if (value.baselineVariant !== undefined && value.baselineVariant !== null) {
        if (!nonEmptyString(value.baselineVariant) || !names.has(value.baselineVariant)) return 'baselineVariant must name one of the variants';
    }
    if (!isRecord(value.guardrails)) return value.guardrails === undefined || value.guardrails === null ? null : 'guardrails must be an object';
    const g = value.guardrails;
    const guard =
        optionalNumber(g.minScore, 'guardrails.minScore', 1) ??
        optionalNumber(g.minPassRate, 'guardrails.minPassRate', 1) ??
        optionalNumber(g.maxFailedCases, 'guardrails.maxFailedCases') ??
        optionalNumber(g.maxAvgCost, 'guardrails.maxAvgCost') ??
        optionalNumber(g.maxAvgDurationMs, 'guardrails.maxAvgDurationMs') ??
        optionalNumber(g.maxScoreDrop, 'guardrails.maxScoreDrop');
    if (guard) return guard;
    if (g.maxScoreDrop !== undefined && !value.baselineVariant) return 'guardrails.maxScoreDrop needs baselineVariant';
    return null;
};
