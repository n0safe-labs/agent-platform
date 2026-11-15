import type { SkillTestCase } from './skills.types';

export interface SkillTestResult {
    name: string;
    passed: boolean;
    failures: string[];
}

/** Pure check of one produced answer against a test case's expectations. */
export function evaluateSkillTest(test: SkillTestCase, output: string): SkillTestResult {
    const failures: string[] = [];
    const text = output ?? '';
    const haystack = text.toLowerCase();
    for (const expected of test.expected.contains ?? []) {
        if (!haystack.includes(expected.toLowerCase())) failures.push(`Expected the answer to contain “${expected}”.`);
    }
    for (const forbidden of test.expected.notContains ?? []) {
        if (haystack.includes(forbidden.toLowerCase())) failures.push(`Did not expect “${forbidden}” in the answer.`);
    }
    for (const pattern of test.expected.patterns ?? []) {
        let regex: RegExp;
        try {
            regex = new RegExp(pattern, 'i');
        } catch {
            failures.push(`The expected pattern “${pattern}” is not valid.`);
            continue;
        }
        if (!regex.test(text)) failures.push(`Expected the answer to match /${pattern}/i.`);
    }
    return { name: test.name, passed: failures.length === 0, failures };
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
