/**
 * Golden evaluation suite model. Checks are declarative, scoring is weighted, and runs can be compared to a baseline
 * to surface regressions. No model calls or network access happen here.
 */

import { isDeepStrictEqual } from 'node:util';
import { normalizeVersionTags, type VersionTags } from './versions';

export type GoldenCheck =
    | { type: 'equals'; path?: string; expected: unknown; weight?: number }
    | { type: 'contains'; path?: string; value: string; weight?: number }
    | { type: 'regex'; path?: string; pattern: string; flags?: string; weight?: number }
    | { type: 'exists'; path: string; weight?: number }
    | { type: 'number'; path?: string; min?: number; max?: number; weight?: number };

export interface GoldenCase {
    id: string;
    checks: readonly GoldenCheck[];
    /** Weight of this case inside the suite score. Defaults to 1. */
    weight?: number;
    /** Minimum weighted check score required to pass. Defaults to 1 (all checks). */
    minScore?: number;
    versions?: VersionTags;
}

export interface GoldenCaseOutput {
    output: unknown;
    cost?: number;
    durationMs?: number;
    tokens?: number;
}

export interface CheckResult {
    index: number;
    type: GoldenCheck['type'];
    passed: boolean;
    weight: number;
    actual: unknown;
    expected: unknown;
}

export interface CaseResult {
    caseId: string;
    passed: boolean;
    score: number;
    weight: number;
    checks: CheckResult[];
    missing: boolean;
    output: unknown;
    cost?: number;
    durationMs?: number;
    tokens?: number;
    versions?: VersionTags;
}

export interface GoldenSuiteResult {
    cases: CaseResult[];
    passed: number;
    failed: number;
    total: number;
    passRate: number;
    score: number;
}

export type EvalCaseStatus = 'added' | 'removed' | 'fixed' | 'regressed' | 'still-failing' | 'unchanged';

export interface EvalCaseRegression {
    caseId: string;
    status: EvalCaseStatus;
    baselineScore: number | null;
    currentScore: number | null;
    scoreDelta: number;
}

export interface EvalRegressionReport {
    regressed: boolean;
    scoreDelta: number;
    passRateDelta: number;
    newlyFailed: string[];
    fixed: string[];
    added: string[];
    removed: string[];
    cases: EvalCaseRegression[];
    reasons: ('new-failures' | 'score-drop')[];
}

const EPSILON = 1e-9;

const finite = (value: unknown, name: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be a finite number`);
    return value;
};

const nonNegative = (value: unknown, name: string): number => {
    const result = finite(value, name);
    if (result < 0) throw new RangeError(`${name} must be non-negative`);
    return result;
};

const nonEmpty = (value: unknown, name: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
    return value.trim();
};

const getPath = (value: unknown, path?: string): unknown => {
    if (path === undefined || path === '') return value;
    let current = value;
    for (const segment of path.split('.')) {
        if (current === null || current === undefined) return undefined;
        if (Array.isArray(current)) {
            const index = Number(segment);
            if (!Number.isInteger(index) || index < 0) return undefined;
            current = current[index];
        } else if (typeof current === 'object') {
            current = (current as Record<string, unknown>)[segment];
        } else {
            return undefined;
        }
    }
    return current;
};

const checkWeight = (check: GoldenCheck): number => (check.weight === undefined ? 1 : nonNegative(check.weight, 'check weight'));

const evaluateCheck = (check: GoldenCheck, output: unknown, index: number): CheckResult => {
    if (!check || typeof check !== 'object') throw new TypeError(`check at index ${index} must be an object`);
    const weight = checkWeight(check);
    const actual = getPath(output, check.path);
    switch (check.type) {
        case 'equals':
            return {
                index,
                type: check.type,
                passed: isDeepStrictEqual(actual, check.expected),
                weight,
                actual,
                expected: check.expected,
            };
        case 'contains': {
            if (typeof check.value !== 'string') throw new TypeError(`contains check at index ${index} needs a string value`);
            const passed =
                typeof actual === 'string'
                    ? actual.includes(check.value)
                    : Array.isArray(actual) && actual.some((item) => isDeepStrictEqual(item, check.value));
            return { index, type: check.type, passed, weight, actual, expected: check.value };
        }
        case 'regex': {
            if (typeof check.pattern !== 'string') throw new TypeError(`regex check at index ${index} needs a pattern`);
            if (check.flags !== undefined && typeof check.flags !== 'string') {
                throw new TypeError(`regex check at index ${index} flags must be a string`);
            }
            const expression = new RegExp(check.pattern, check.flags);
            const passed = typeof actual === 'string' && expression.test(actual);
            return { index, type: check.type, passed, weight, actual, expected: check.pattern };
        }
        case 'exists':
            return {
                index,
                type: check.type,
                passed: actual !== undefined && actual !== null,
                weight,
                actual,
                expected: true,
            };
        case 'number': {
            if (check.min === undefined && check.max === undefined) {
                throw new TypeError(`number check at index ${index} needs a min or max bound`);
            }
            const min = check.min === undefined ? undefined : finite(check.min, 'number check min');
            const max = check.max === undefined ? undefined : finite(check.max, 'number check max');
            if (min !== undefined && max !== undefined && min > max) throw new RangeError('number check min must not exceed max');
            const passed =
                typeof actual === 'number' &&
                Number.isFinite(actual) &&
                (min === undefined || actual >= min) &&
                (max === undefined || actual <= max);
            return { index, type: check.type, passed, weight, actual, expected: { min, max } };
        }
        default:
            throw new TypeError(`unknown check type "${String((check as { type?: unknown }).type)}"`);
    }
};

const caseWeight = (goldenCase: GoldenCase): number =>
    goldenCase.weight === undefined ? 1 : nonNegative(goldenCase.weight, `case "${goldenCase.id}" weight`);

const caseMinScore = (goldenCase: GoldenCase): number => {
    const minScore = goldenCase.minScore === undefined ? 1 : finite(goldenCase.minScore, `case "${goldenCase.id}" minScore`);
    if (minScore < 0 || minScore > 1) throw new RangeError(`case "${goldenCase.id}" minScore must be between 0 and 1`);
    return minScore;
};

const optionalMetric = (value: unknown, name: string): number | undefined =>
    value === undefined ? undefined : nonNegative(value, name);

export const evaluateGoldenSuite = (
    cases: readonly GoldenCase[],
    outputs: Readonly<Record<string, GoldenCaseOutput>>,
): GoldenSuiteResult => {
    if (!Array.isArray(cases)) throw new TypeError('golden cases must be an array');
    if (!outputs || typeof outputs !== 'object') throw new TypeError('golden outputs must be an object');
    const ids = new Set<string>();
    const results: CaseResult[] = [];

    for (const [caseIndex, goldenCase] of cases.entries()) {
        if (!goldenCase || typeof goldenCase !== 'object') throw new TypeError(`golden case at index ${caseIndex} must be an object`);
        const caseId = nonEmpty(goldenCase.id, `golden case at index ${caseIndex} id`);
        if (ids.has(caseId)) throw new RangeError(`duplicate golden case id "${caseId}"`);
        ids.add(caseId);
        if (!Array.isArray(goldenCase.checks)) throw new TypeError(`golden case "${caseId}" checks must be an array`);
        const weight = caseWeight(goldenCase);
        const minScore = caseMinScore(goldenCase);
        const versions = goldenCase.versions === undefined ? undefined : normalizeVersionTags(goldenCase.versions);
        const entry = outputs[caseId];

        if (!entry || typeof entry !== 'object') {
            results.push({
                caseId,
                passed: false,
                score: 0,
                weight,
                checks: [],
                missing: true,
                output: undefined,
                ...(versions === undefined ? {} : { versions }),
            });
            continue;
        }

        const checkList: readonly GoldenCheck[] = goldenCase.checks;
        const checks = checkList.map((check, index) => evaluateCheck(check, entry.output, index));
        const totalWeight = checks.reduce((sum, check) => sum + check.weight, 0);
        const passedWeight = checks.reduce((sum, check) => sum + (check.passed ? check.weight : 0), 0);
        const score = totalWeight === 0 ? 1 : passedWeight / totalWeight;
        const result: CaseResult = {
            caseId,
            passed: score + EPSILON >= minScore,
            score,
            weight,
            checks,
            missing: false,
            output: entry.output,
            ...(entry.cost === undefined ? {} : { cost: optionalMetric(entry.cost, `case "${caseId}" cost`) }),
            ...(entry.durationMs === undefined
                ? {}
                : { durationMs: optionalMetric(entry.durationMs, `case "${caseId}" durationMs`) }),
            ...(entry.tokens === undefined ? {} : { tokens: optionalMetric(entry.tokens, `case "${caseId}" tokens`) }),
            ...(versions === undefined ? {} : { versions }),
        };
        results.push(result);
    }

    const total = results.length;
    const passed = results.filter((result) => result.passed).length;
    const totalWeight = results.reduce((sum, result) => sum + result.weight, 0);
    const weightedScore =
        totalWeight === 0
            ? total === 0
                ? 1
                : 0
            : results.reduce((sum, result) => sum + result.score * result.weight, 0) / totalWeight;

    return {
        cases: results,
        passed,
        failed: total - passed,
        total,
        passRate: total === 0 ? 1 : passed / total,
        score: weightedScore,
    };
};

export const compareEvalRuns = (
    current: GoldenSuiteResult,
    baseline: GoldenSuiteResult,
    options: { tolerance?: number } = {},
): EvalRegressionReport => {
    const tolerance = options.tolerance === undefined ? 0 : nonNegative(options.tolerance, 'tolerance');
    const currentById = new Map(current.cases.map((result) => [result.caseId, result]));
    const baselineById = new Map(baseline.cases.map((result) => [result.caseId, result]));
    const rows: EvalCaseRegression[] = [];
    const newlyFailed: string[] = [];
    const fixed: string[] = [];
    const added: string[] = [];
    const removed: string[] = [];

    const statusFor = (baselineResult: CaseResult | undefined, currentResult: CaseResult | undefined): EvalCaseStatus => {
        if (!baselineResult) return 'added';
        if (!currentResult) return 'removed';
        if (baselineResult.passed && !currentResult.passed) return 'regressed';
        if (!baselineResult.passed && currentResult.passed) return 'fixed';
        if (!baselineResult.passed && !currentResult.passed) return 'still-failing';
        return 'unchanged';
    };

    for (const currentResult of current.cases) {
        const baselineResult = baselineById.get(currentResult.caseId);
        const status = statusFor(baselineResult, currentResult);
        rows.push({
            caseId: currentResult.caseId,
            status,
            baselineScore: baselineResult?.score ?? null,
            currentScore: currentResult.score,
            scoreDelta: currentResult.score - (baselineResult?.score ?? 0),
        });
        if (status === 'regressed') newlyFailed.push(currentResult.caseId);
        if (status === 'fixed') fixed.push(currentResult.caseId);
        if (status === 'added') added.push(currentResult.caseId);
    }

    for (const baselineResult of baseline.cases) {
        if (currentById.has(baselineResult.caseId)) continue;
        rows.push({
            caseId: baselineResult.caseId,
            status: 'removed',
            baselineScore: baselineResult.score,
            currentScore: null,
            scoreDelta: -baselineResult.score,
        });
        removed.push(baselineResult.caseId);
    }

    rows.sort((left, right) => left.caseId.localeCompare(right.caseId));
    const scoreDelta = current.score - baseline.score;
    const passRateDelta = current.passRate - baseline.passRate;
    const reasons: ('new-failures' | 'score-drop')[] = [];
    if (newlyFailed.length > 0) reasons.push('new-failures');
    if (scoreDelta < -tolerance) reasons.push('score-drop');

    return {
        regressed: reasons.length > 0,
        scoreDelta,
        passRateDelta,
        newlyFailed: newlyFailed.sort(),
        fixed: fixed.sort(),
        added: added.sort(),
        removed: removed.sort(),
        cases: rows,
        reasons,
    };
};
