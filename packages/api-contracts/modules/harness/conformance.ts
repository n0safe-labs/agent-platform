import type { CompiledHarness } from './compile';
import { compileHarness } from './compile';
import type { HarnessLintCode, HarnessLintResult } from './lint';
import { lintHarness } from './lint';
import { validateHarnessOutput } from './output-contract';
import { harnessSpecSchema, type HarnessOutputContract, type HarnessSpec, type HarnessSpecInput } from './spec';

export interface HarnessConformanceExpectation {
    compileOk: boolean;
    lintOk: boolean;
    /** Codes that must be present; other issues are allowed. */
    lintCodes?: HarnessLintCode[];
    phaseIds?: string[];
    missingVariables?: string[];
}

export interface HarnessConformanceCase {
    name: string;
    spec: HarnessSpecInput;
    variables?: Record<string, unknown>;
    knownTools?: string[];
    expect: HarnessConformanceExpectation;
}

export interface HarnessConformanceResult {
    name: string;
    passed: boolean;
    failures: string[];
    lint: HarnessLintResult;
    compile: CompiledHarness;
}

const TOOLS = ['read', 'search', 'list', 'write', 'edit', 'shell', 'git_push'];

/** Standard cases every harness implementation must agree on. */
export const HARNESS_CONFORMANCE_CASES: readonly HarnessConformanceCase[] = [
    {
        name: 'valid planner harness compiles and lints clean',
        spec: {
            id: 'valid',
            name: 'Valid planner',
            version: '1.0.0',
            variables: [{ name: 'task', type: 'string', required: true, description: 'the request' }],
            phases: [
                {
                    id: 'plan',
                    name: 'Plan',
                    role: 'planner',
                    prompt: 'Plan {{task}} with read-only tools.',
                    tools: { allow: ['read', 'search'] },
                },
            ],
            completion: { requirePhases: ['plan'], criteria: ['a concrete plan exists'] },
            tools: { allow: ['read', 'search'] },
        },
        variables: { task: 'fix the login redirect' },
        knownTools: TOOLS,
        expect: {
            compileOk: true,
            lintOk: true,
            phaseIds: ['plan'],
            missingVariables: [],
        },
    },
    {
        name: 'duplicate phase ids are refused',
        spec: {
            id: 'duplicate',
            name: 'Duplicate',
            version: '1.0.0',
            phases: [
                { id: 'same', name: 'One', prompt: 'first' },
                { id: 'same', name: 'Two', prompt: 'second' },
            ],
            completion: { requirePhases: ['same'] },
        },
        expect: { compileOk: true, lintOk: false, lintCodes: ['duplicate_phase_id'] },
    },
    {
        name: 'a harness without a completion contract is refused',
        spec: {
            id: 'no-completion',
            name: 'No completion',
            version: '1.0.0',
            phases: [{ id: 'work', name: 'Work', prompt: 'do the work' }],
        },
        expect: { compileOk: true, lintOk: false, lintCodes: ['missing_completion_contract'] },
    },
    {
        name: 'a read-only reviewer cannot receive a write tool',
        spec: {
            id: 'unsafe',
            name: 'Unsafe reviewer',
            version: '1.0.0',
            phases: [{ id: 'review', name: 'Review', role: 'reviewer', prompt: 'review', tools: { allow: ['write'] } }],
            completion: { requirePhases: ['review'], criteria: ['reviewed'] },
        },
        knownTools: TOOLS,
        expect: { compileOk: true, lintOk: false, lintCodes: ['unsafe_tool_grant'] },
    },
    {
        name: 'unknown tools are caught against the runtime tool set',
        spec: {
            id: 'unknown-tool',
            name: 'Unknown tool',
            version: '1.0.0',
            phases: [{ id: 'work', name: 'Work', prompt: 'work', tools: { allow: ['teleport'] } }],
            completion: { requirePhases: ['work'], criteria: ['done'] },
        },
        knownTools: TOOLS,
        expect: { compileOk: true, lintOk: false, lintCodes: ['unknown_tool'] },
    },
    {
        name: 'a phase without a prompt is refused',
        spec: {
            id: 'no-prompt',
            name: 'No prompt',
            version: '1.0.0',
            phases: [{ id: 'work', name: 'Work', prompt: '' }],
            completion: { requirePhases: ['work'], criteria: ['done'] },
        },
        expect: { compileOk: true, lintOk: false, lintCodes: ['missing_prompt'] },
    },
    {
        name: 'a phase budget above the harness cap is contradictory',
        spec: {
            id: 'budget',
            name: 'Budget conflict',
            version: '1.0.0',
            maxSteps: 5,
            phases: [{ id: 'work', name: 'Work', prompt: 'work', budgets: { maxSteps: 20 } }],
            completion: { requirePhases: ['work'], criteria: ['done'] },
        },
        expect: { compileOk: true, lintOk: false, lintCodes: ['budget_conflict'] },
    },
    {
        name: 'undeclared prompt variables are unresolved',
        spec: {
            id: 'variable',
            name: 'Unresolved variable',
            version: '1.0.0',
            phases: [{ id: 'work', name: 'Work', prompt: 'do {{mystery}}' }],
            completion: { requirePhases: ['work'], criteria: ['done'] },
        },
        expect: { compileOk: false, lintOk: false, lintCodes: ['unresolved_variable'] },
    },
    {
        name: 'a required variable without a value is reported by the compiler',
        spec: {
            id: 'required-variable',
            name: 'Required variable',
            version: '1.0.0',
            variables: [{ name: 'task', type: 'string', required: true }],
            phases: [{ id: 'work', name: 'Work', prompt: 'do {{task}}' }],
            completion: { requirePhases: ['work'], criteria: ['done'] },
        },
        expect: { compileOk: false, lintOk: true, missingVariables: ['task'] },
    },
    {
        name: 'a requires cycle leaves every phase unreachable',
        spec: {
            id: 'cycle',
            name: 'Cycle',
            version: '1.0.0',
            phases: [
                { id: 'a', name: 'A', prompt: 'a', requires: ['b'] },
                { id: 'b', name: 'B', prompt: 'b', requires: ['a'] },
            ],
            completion: { requirePhases: ['a'] },
        },
        expect: { compileOk: true, lintOk: false, lintCodes: ['unreachable_phase'] },
    },
];

/** Run conformance cases (defaults to the standard set) and report every expectation that failed. */
export function runHarnessConformance(
    cases: readonly HarnessConformanceCase[] = HARNESS_CONFORMANCE_CASES,
): HarnessConformanceResult[] {
    return cases.map((testCase) => {
        const spec = harnessSpecSchema.parse(testCase.spec);
        const lint = lintHarness(spec, { knownTools: testCase.knownTools });
        const compile = compileHarness(spec, testCase.variables ?? {});
        const failures: string[] = [];

        if (compile.ok !== testCase.expect.compileOk) {
            failures.push(`compile.ok: expected ${testCase.expect.compileOk}, got ${compile.ok}`);
        }
        if (lint.ok !== testCase.expect.lintOk) {
            failures.push(`lint.ok: expected ${testCase.expect.lintOk}, got ${lint.ok}`);
        }
        for (const code of testCase.expect.lintCodes ?? []) {
            if (!lint.issues.some((issue) => issue.code === code)) failures.push(`lint is missing code "${code}"`);
        }
        if (testCase.expect.phaseIds) {
            const actual = compile.phases.map((phase) => phase.id);
            if (JSON.stringify(actual) !== JSON.stringify(testCase.expect.phaseIds)) {
                failures.push(`phase ids: expected ${testCase.expect.phaseIds.join(', ')}, got ${actual.join(', ')}`);
            }
        }
        if (testCase.expect.missingVariables) {
            const actual = compile.missingVariables.map((issue) => issue.name).sort();
            const expected = [...testCase.expect.missingVariables].sort();
            if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                failures.push(`missing variables: expected ${expected.join(', ')}; got ${actual.join(', ')}`);
            }
        }

        return { name: testCase.name, passed: failures.length === 0, failures, lint, compile };
    });
}

/** One recorded task sample stored with a harness and replayed offline. */
export interface HarnessRecordedSample {
    name: string;
    task?: string;
    variables?: Record<string, unknown>;
    expected: {
        compileOk?: boolean;
        lintOk?: boolean;
        lintCodes?: string[];
        phaseIds?: string[];
        output?: { contract: HarnessOutputContract; text: string; ok: boolean };
    };
    /** The last recorded verdict; a sample that used to pass and now fails is a regression. */
    previousStatus?: 'passed' | 'failed';
}

export interface HarnessRecordedSampleResult {
    name: string;
    passed: boolean;
    regression: boolean;
    failures: string[];
    compile: CompiledHarness;
    lint: HarnessLintResult;
}

/** Run a stored harness against recorded samples; the spec is shared, only variables and expectations vary. */
export function runHarnessSampleSuite(spec: HarnessSpec, samples: readonly HarnessRecordedSample[]): HarnessRecordedSampleResult[] {
    return samples.map((sample) => {
        const lint = lintHarness(spec);
        const compile = compileHarness(spec, sample.variables ?? {});
        const failures: string[] = [];
        const expected = sample.expected;

        if (expected.compileOk !== undefined && compile.ok !== expected.compileOk) {
            failures.push(`compile.ok: expected ${expected.compileOk}, got ${compile.ok}`);
        }
        if (expected.lintOk !== undefined && lint.ok !== expected.lintOk) {
            failures.push(`lint.ok: expected ${expected.lintOk}, got ${lint.ok}`);
        }
        for (const code of expected.lintCodes ?? []) {
            if (!lint.issues.some((issue) => issue.code === code)) failures.push(`lint is missing code "${code}"`);
        }
        if (expected.phaseIds) {
            const actual = compile.phases.map((phase) => phase.id);
            if (JSON.stringify(actual) !== JSON.stringify(expected.phaseIds)) {
                failures.push(`phase ids: expected ${expected.phaseIds.join(', ')}, got ${actual.join(', ')}`);
            }
        }
        if (expected.output) {
            const validation = validateHarnessOutput(expected.output.text, expected.output.contract);
            if (validation.ok !== expected.output.ok) {
                failures.push(`output: expected ${expected.output.ok ? 'valid' : 'invalid'}, got ${validation.ok ? 'valid' : 'invalid'}`);
                failures.push(...validation.problems.map((problem) => `output: ${problem}`));
            }
        }

        const passed = failures.length === 0;
        return { name: sample.name, passed, regression: sample.previousStatus === 'passed' && !passed, failures, compile, lint };
    });
}
