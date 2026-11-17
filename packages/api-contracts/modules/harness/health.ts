import type { HarnessSpec } from './spec';

/**
 * Harness health: one weighted score over what can be known without running a job.
 * Lint says whether the definition is sound, conformance/eval whether it works, usage whether it is trusted,
 * canary whether risky changes are staged, coverage whether every phase is specified.
 */

export const HARNESS_HEALTH_COMPONENT_IDS = ['lint', 'conformance', 'usage', 'canary', 'coverage'] as const;
export type HarnessHealthComponentId = (typeof HARNESS_HEALTH_COMPONENT_IDS)[number];

export interface HarnessHealthComponent {
    id: HarnessHealthComponentId;
    label: string;
    weight: number;
    score: number;
    reasons: string[];
}

export type HarnessHealthGrade = 'healthy' | 'fair' | 'at_risk' | 'critical';

export interface HarnessHealthTrend {
    direction: 'up' | 'down' | 'flat';
    delta: number;
    /** Health scores implied by the conformance history, oldest first. */
    points: number[];
}

export interface HarnessHealthReport {
    score: number;
    grade: HarnessHealthGrade;
    components: HarnessHealthComponent[];
    reasons: string[];
    trend: HarnessHealthTrend;
}

export interface HarnessHealthInput {
    spec: HarnessSpec;
    lint: { ok: boolean; errors: number; warnings: number };
    /** Conformance runs for this harness; `latestScore` is 0..100. */
    conformance?: { latestScore: number | null; regressions: number; runs: number; delta: number; points: number[] } | null;
    usage?: { jobs: number; successRate: number; meanEvalScore: number | null } | null;
    /** Canary metadata from the stored document; absent means no canary is configured. */
    canary?: { configured: boolean; percentage: number } | null;
}

const WEIGHTS: Record<HarnessHealthComponentId, number> = {
    lint: 0.3,
    conformance: 0.25,
    usage: 0.2,
    canary: 0.1,
    coverage: 0.15,
};

const clamp = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

/** How much of the spec is actually specified: prompts, output contracts, stop rules and a completion contract. */
export function harnessCoverage(spec: HarnessSpec): { score: number; covered: number; total: number; gaps: string[] } {
    const gaps: string[] = [];
    let total = 1;
    let covered = 0;
    if (spec.completion.requirePhases.length + spec.completion.requireOutputs.length + spec.completion.criteria.length > 0 || spec.completion.verifyCommand) {
        covered += 1;
    } else {
        gaps.push('no completion contract');
    }
    for (const phase of spec.phases) {
        total += 3;
        if (phase.prompt.trim() !== '') covered += 1;
        else gaps.push(`phase "${phase.id}" has no prompt`);
        if (phase.outputContract.fields.length > 0 || phase.outputContract.format !== 'text' || phase.outputContract.schema !== '') covered += 1;
        else gaps.push(`phase "${phase.id}" has no output contract`);
        if (phase.stopConditions.length > 0) covered += 1;
        else gaps.push(`phase "${phase.id}" has no stop condition`);
    }
    return { score: total === 0 ? 0 : clamp((covered / total) * 100), covered, total, gaps };
}

function lintComponent(input: HarnessHealthInput): HarnessHealthComponent {
    const { ok, errors, warnings } = input.lint;
    const reasons: string[] = [];
    if (ok && errors === 0) reasons.push('lints without errors');
    else reasons.push(`${errors} lint error(s)`);
    if (warnings > 0) reasons.push(`${warnings} warning(s)`);
    return { id: 'lint', label: 'Lint', weight: WEIGHTS.lint, score: clamp(100 - errors * 25 - warnings * 5), reasons };
}

function conformanceComponent(input: HarnessHealthInput): HarnessHealthComponent {
    const score = input.conformance?.latestScore ?? input.usage?.meanEvalScore ?? null;
    const regressions = input.conformance?.regressions ?? 0;
    const reasons: string[] = [];
    if (score === null) reasons.push('no conformance or eval score yet');
    else reasons.push(`latest score ${Math.round(score)}`);
    if (regressions > 0) reasons.push(`${regressions} regression(s) in the latest run`);
    if (input.conformance?.delta && input.conformance.delta < 0) reasons.push(`down ${Math.abs(input.conformance.delta)} since the previous run`);
    return {
        id: 'conformance',
        label: 'Eval & conformance',
        weight: WEIGHTS.conformance,
        score: score === null ? 50 : clamp(score - regressions * 10),
        reasons,
    };
}

function usageComponent(input: HarnessHealthInput): HarnessHealthComponent {
    const usage = input.usage;
    if (!usage || usage.jobs === 0) {
        return { id: 'usage', label: 'Usage', weight: WEIGHTS.usage, score: 50, reasons: ['No runs yet: the score is neutral, not passing'] };
    }
    const reasons = [`${usage.jobs} run(s), ${Math.round(usage.successRate * 100)}% succeeded`];
    return { id: 'usage', label: 'Usage', weight: WEIGHTS.usage, score: clamp(usage.successRate * 100), reasons };
}

/**
 * Canary is read from the stored document metadata, so the health card may say “Configured”, never “Passing”.
 * Whether jobs actually reach it is the executor's business, not this score's.
 */
function canaryComponent(input: HarnessHealthInput): HarnessHealthComponent {
    const canary = input.canary;
    if (!canary?.configured) {
        return { id: 'canary', label: 'Canary (configured)', weight: WEIGHTS.canary, score: 75, reasons: ['no canary configured; risky changes land everywhere'] };
    }
    if (canary.percentage <= 0) {
        return { id: 'canary', label: 'Canary (configured)', weight: WEIGHTS.canary, score: 40, reasons: ['a canary document is configured but its share is 0%'] };
    }
    return {
        id: 'canary',
        label: 'Canary (configured)',
        weight: WEIGHTS.canary,
        score: 100,
        reasons: [`canary configured at ${Math.round(canary.percentage)}% of jobs (metadata, not a passing run)`],
    };
}

function coverageComponent(input: HarnessHealthInput): HarnessHealthComponent {
    const coverage = harnessCoverage(input.spec);
    return {
        id: 'coverage',
        label: 'Coverage',
        weight: WEIGHTS.coverage,
        score: coverage.score,
        reasons: [`${coverage.covered}/${coverage.total} specification checks`, ...coverage.gaps.slice(0, 3)],
    };
}

function gradeOf(score: number): HarnessHealthGrade {
    if (score >= 85) return 'healthy';
    if (score >= 65) return 'fair';
    if (score >= 40) return 'at_risk';
    return 'critical';
}

/** Weighted health with reasons and a trend derived from the conformance history. Pure. */
export function scoreHarnessHealth(input: HarnessHealthInput): HarnessHealthReport {
    const components = [lintComponent(input), conformanceComponent(input), usageComponent(input), canaryComponent(input), coverageComponent(input)];
    const score = clamp(components.reduce((total, component) => total + component.score * component.weight, 0));

    const others = components.filter((component) => component.id !== 'conformance');
    const base = others.reduce((total, component) => total + component.score * component.weight, 0);
    const points = (input.conformance?.points ?? []).map((point) => clamp(base + clamp(point) * WEIGHTS.conformance));
    const current = typeof input.conformance?.latestScore === 'number' ? clamp(input.conformance.latestScore) : null;
    if (current !== null) {
        const latest = clamp(base + current * WEIGHTS.conformance);
        if (points.at(-1) !== latest) points.push(latest);
    }
    const delta = points.length >= 2 ? points.at(-1)! - points.at(-2)! : 0;

    return {
        score,
        grade: gradeOf(score),
        components,
        reasons: components.map((component) => `${component.label}: ${component.reasons[0] ?? 'no data'} (${component.score}/100)`),
        trend: { direction: delta > 1 ? 'up' : delta < -1 ? 'down' : 'flat', delta, points },
    };
}
