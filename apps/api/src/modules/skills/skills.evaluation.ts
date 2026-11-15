import type { SkillExpectedChecks, SkillTestCase } from './skills.types';

export interface SkillCheckResult {
    kind: 'contains' | 'notContains' | 'pattern';
    value: string;
    passed: boolean;
    /** Why the check failed, or what it confirmed; shown verbatim in the studio. */
    message: string;
}

/** Pure per-check scoring of one sample against declared contains/notContains/patterns. */
export function evaluateSkillChecks(expected: SkillExpectedChecks, sample: string): { passed: boolean; checks: SkillCheckResult[] } {
    const checks: SkillCheckResult[] = [];
    const text = sample ?? '';
    const haystack = text.toLowerCase();
    for (const value of expected.contains ?? []) {
        const passed = haystack.includes(value.toLowerCase());
        checks.push({ kind: 'contains', value, passed, message: passed ? `Contains “${value}”.` : `Expected the answer to contain “${value}”.` });
    }
    for (const value of expected.notContains ?? []) {
        const passed = !haystack.includes(value.toLowerCase());
        checks.push({ kind: 'notContains', value, passed, message: passed ? `Does not contain “${value}”.` : `Did not expect “${value}” in the answer.` });
    }
    for (const value of expected.patterns ?? []) {
        let regex: RegExp;
        try {
            regex = new RegExp(value, 'i');
        } catch {
            checks.push({ kind: 'pattern', value, passed: false, message: `The expected pattern “${value}” is not valid.` });
            continue;
        }
        const passed = regex.test(text);
        checks.push({ kind: 'pattern', value, passed, message: passed ? `Matches /${value}/i.` : `Expected the answer to match /${value}/i.` });
    }
    return { passed: checks.every((check) => check.passed), checks };
}

export interface SkillTestResult {
    name: string;
    passed: boolean;
    failures: string[];
}

/** Pure check of one produced answer against a test case's expectations. */
export function evaluateSkillTest(test: SkillTestCase, output: string): SkillTestResult {
    const { passed, checks } = evaluateSkillChecks(test.expected, output);
    return { name: test.name, passed, failures: checks.filter((check) => !check.passed).map((check) => check.message) };
}

export interface SkillSuiteResult {
    passed: boolean;
    results: SkillTestResult[];
}

/** Runs every case; `outputs` is keyed by case name, so a missing answer fails rather than throws. */
export function evaluateSkillSuite(testCases: readonly SkillTestCase[], outputs: Record<string, string>): SkillSuiteResult {
    const results = testCases.map((test) => evaluateSkillTest(test, outputs[test.name] ?? ''));
    return { passed: results.every((result) => result.passed), results };
}
