import { describe, expect, it } from 'vitest';
import type { JobEvent } from './session';
import {
    EMPTY_PROOF,
    adversarialChecks,
    analyseImpact,
    assessProof,
    candidateTests,
    changedFilesFromEvents,
    coverageGaps,
    draftTest,
    flakyIndex,
    matchCoverageFile,
    mutationTargets,
    observedTestFiles,
    outputSignal,
    parseCoverage,
    parseTestOutput,
    type CoverageFile,
    type FlakyIndex,
} from './quality';

let seq = 0;
const event = (type: string, payload: Record<string, unknown> | null = null, level: 'info' | 'error' = 'info'): JobEvent => {
    seq += 1;
    return { id: `e${seq}`, seq, type, level, message: null, payload, createdAt: new Date(2026, 0, 1, 0, 0, seq).toISOString() } as JobEvent;
};

const testRun = (id: string, command: string, output: string, isError = false, at = '2026-01-01T00:00:00.000Z'): JobEvent[] => [
    event('agent.tool.started', { toolCallId: id, toolName: 'run_command', input: JSON.stringify({ command }) }),
    event('agent.tool.completed', { toolCallId: id, output, isError }),
];

describe('test impact', () => {
    it('reads the publication change set and edits the agent made', () => {
        const events = [
            event('publication.changes', {
                repository: 'acme/shop',
                files: [
                    { path: 'src/checkout.ts', status: 'modified', additions: 8, deletions: 2 },
                    { path: 'src/checkout.test.ts', status: 'modified', additions: 3, deletions: 0 },
                    { path: 'docs/readme.md', status: 'added', additions: 4, deletions: 0 },
                ],
                total: 3,
            }),
            event('agent.tool.started', { toolCallId: 'w1', toolName: 'write', input: JSON.stringify({ path: 'src/pricing.ts', content: 'export const price = 1;\n' }) }),
            event('agent.tool.completed', { toolCallId: 'w1', output: 'ok' }),
            event('agent.tool.started', { toolCallId: 'r1', toolName: 'read', input: JSON.stringify({ path: 'src/ignored.ts' }) }),
            event('agent.tool.completed', { toolCallId: 'r1', output: 'text' }),
        ];
        expect(changedFilesFromEvents(events)).toEqual([
            expect.objectContaining({ path: 'docs/readme.md', status: 'added', source: 'publication' }),
            expect.objectContaining({ path: 'src/checkout.test.ts', source: 'publication' }),
            expect.objectContaining({ path: 'src/checkout.ts', additions: 8, deletions: 2, source: 'publication' }),
            expect.objectContaining({ path: 'src/pricing.ts', status: 'added', source: 'tool call' }),
        ]);
    });

    it('selects a changed test with the same name and otherwise names the conventional candidates', () => {
        const changed = changedFilesFromEvents([
            event('publication.changes', {
                repository: 'acme/shop',
                files: [
                    { path: 'src/checkout.ts', status: 'modified', additions: 1, deletions: 1 },
                    { path: 'src/checkout.test.ts', status: 'modified', additions: 1, deletions: 0 },
                ],
                total: 2,
            }),
        ]);
        const candidates = candidateTests(changed);
        expect(candidates).toEqual(
            expect.arrayContaining([
                { path: 'src/checkout.test.ts', forFile: 'src/checkout.ts', confidence: 'likely', reason: 'Changed test has the same name as this source file' },
                { path: 'src/checkout.test.ts', forFile: 'src/checkout.test.ts', confidence: 'likely', reason: 'Changed test file' },
            ]),
        );

        const onlySource = candidateTests([
            { path: 'src/lib/parse.ts', status: 'modified', additions: 1, deletions: 0, repository: 'acme/shop', source: 'tool call' },
        ]);
        expect(onlySource).toEqual(
            expect.arrayContaining([
                { path: 'src/lib/parse.test.ts', forFile: 'src/lib/parse.ts', confidence: 'possible', reason: 'Naming convention (same directory)' },
                { path: 'tests/parse.test.ts', forFile: 'src/lib/parse.ts', confidence: 'unverified', reason: 'Naming convention (test root)' },
            ]),
        );
        expect(onlySource.every((candidate) => candidate.path !== 'src/lib/parse.test.ts' || candidate.confidence === 'possible')).toBe(true);
    });

    it('does not invent tests for documentation and understands python and go names', () => {
        const docs = candidateTests([{ path: 'docs/guide.md', status: 'modified', additions: 1, deletions: 0, repository: 'acme/shop', source: 'tool call' }]);
        expect(docs).toEqual([]);
        const python = candidateTests([{ path: 'pkg/parse.py', status: 'modified', additions: 1, deletions: 0, repository: 'acme/shop', source: 'tool call' }]);
        expect(python.map((candidate) => candidate.path)).toEqual(expect.arrayContaining(['pkg/test_parse.py']));
        const go = candidateTests([{ path: 'pkg/parse.go', status: 'modified', additions: 1, deletions: 0, repository: 'acme/shop', source: 'tool call' }]);
        expect(go.map((candidate) => candidate.path)).toContain('pkg/parse_test.go');
    });

    it('promotes a test the job actually ran to a likely candidate', () => {
        const events = testRun('t1', 'bun test src/checkout.test.ts', 'Tests: 3 passed\nexit code 0');
        const changed = [{ path: 'src/checkout.ts', status: 'modified' as const, additions: 1, deletions: 0, repository: 'acme/shop', source: 'publication' as const }];
        expect(observedTestFiles(events)).toEqual(['src/checkout.test.ts']);
        expect(candidateTests(changed, observedTestFiles(events))).toEqual(
            expect.arrayContaining([{ path: 'src/checkout.test.ts', forFile: 'src/checkout.ts', confidence: 'likely', reason: 'The job ran this test' }]),
        );
    });

    it('summarises impact and calls out sources with no conventional test', () => {
        const impact = analyseImpact([
            event('publication.changes', {
                repository: 'acme/shop',
                files: [{ path: 'src/checkout.ts', status: 'modified', additions: 1, deletions: 1 }],
                total: 1,
            }),
        ]);
        expect(impact.changedTests).toEqual([]);
        expect(impact.files).toHaveLength(1);
        expect(impact.candidates.length).toBeGreaterThan(0);
    });
});

describe('coverage parsing', () => {
    const coverageFile = (path: string, pct: number): CoverageFile => ({ path, lines: { covered: pct, total: 100, pct }, branches: null, functions: null });

    it('reads Istanbul JSON coverage-summary', () => {
        const report = parseCoverage(
            JSON.stringify({
                total: { lines: { total: 20, covered: 18, pct: 90 }, branches: { total: 4, covered: 2, pct: 50 } },
                '/repo/src/checkout.ts': { lines: { total: 10, covered: 9, pct: 90 }, branches: { total: 2, covered: 1, pct: 50 }, functions: { total: 2, covered: 2, pct: 100 } },
            }),
        );
        expect(report.format).toBe('json');
        expect(report.files).toEqual([
            { path: 'repo/src/checkout.ts', lines: { covered: 9, total: 10, pct: 90 }, branches: { covered: 1, total: 2, pct: 50 }, functions: { covered: 2, total: 2, pct: 100 } },
        ]);
        expect(report.total?.pct).toBe(90);
    });

    it('reads lcov and falls back to DA records for line counts', () => {
        const report = parseCoverage(['TN:', 'SF:src/a.ts', 'DA:1,1', 'DA:2,0', 'DA:3,1', 'BRF:4', 'BRH:2', 'end_of_record'].join('\n'));
        expect(report.format).toBe('lcov');
        expect(report.files[0]).toMatchObject({ path: 'src/a.ts', lines: { covered: 2, total: 3, pct: 66.67 }, branches: { covered: 2, total: 4, pct: 50 } });
    });

    it('reads an istanbul text table with nested files and a total', () => {
        const table = [
            'File            | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s',
            '----------------|---------|----------|---------|---------|-------------------',
            'All files       |   82.00 |    70.00 |   60.00 |   82.00 |',
            ' src/           |   82.00 |    70.00 |   60.00 |   82.00 |',
            '  a.ts          |  100.00 |   100.00 |  100.00 |  100.00 |',
            '  b.ts          |   40.00 |    40.00 |   20.00 |   40.00 |',
        ].join('\n');
        const report = parseCoverage(table);
        expect(report.format).toBe('table');
        expect(report.files.map((file) => [file.path, file.lines.pct])).toEqual([
            ['src/a.ts', 100],
            ['src/b.ts', 40],
        ]);
        expect(report.total?.pct).toBe(82);
    });

    it('reads a Go overall percentage and says what is missing', () => {
        const report = parseCoverage('ok  github.com/acme/shop  0.4s  coverage: 71.5% of statements');
        expect(report).toMatchObject({ format: 'go', files: [], total: { pct: 71.5 } });
        expect(report.warnings[0]).toMatch(/per-file/);
    });

    it('never pretends unknown text is coverage', () => {
        const report = parseCoverage('all good here');
        expect(report).toMatchObject({ format: 'none', files: [], total: null });
        expect(report.warnings[0]).toMatch(/not an lcov/);
    });

    it('matches absolute report paths and marks basename-only matches as uncertain', () => {
        expect(matchCoverageFile('src/a.ts', [coverageFile('/home/me/repo/src/a.ts', 90)])).toMatchObject({ match: 'suffix' });
        expect(matchCoverageFile('src/a.ts', [coverageFile('other/a.ts', 90)])).toMatchObject({ match: 'basename' });
        expect(matchCoverageFile('src/a.ts', [coverageFile('src/b.ts', 90)])).toBeNull();
    });

    it('shows changed-file gaps, skips tests and docs, and does not call a missing file covered', () => {
        const gaps = coverageGaps(
            ['src/a.ts', 'src/b.ts', 'src/missing.ts', 'src/a.test.ts', 'docs/readme.md'],
            [coverageFile('src/a.ts', 100), coverageFile('src/b.ts', 40)],
            80,
        );
        expect(gaps).toEqual([
            expect.objectContaining({ file: 'src/a.ts', pct: 100, status: 'pass', match: 'exact' }),
            expect.objectContaining({ file: 'src/b.ts', pct: 40, status: 'below', delta: 40 }),
            expect.objectContaining({ file: 'src/missing.ts', pct: null, status: 'missing', match: 'none' }),
        ]);
    });

    it('has no gaps at all before a report is pasted', () => {
        expect(coverageGaps(['src/a.ts'], [], 80)).toEqual([]);
    });
});

describe('test synthesis', () => {
    it('finds an exported TypeScript function and writes a same-directory skeleton', () => {
        const draft = draftTest('export function add(a: number, b: number) {\n    return a + b;\n}\n', 'src/math.ts');
        expect(draft).toMatchObject({ language: 'typescript', subject: 'add', fileName: 'src/math.test.ts' });
        expect(draft.content).toContain("import { add } from './math';");
        expect(draft.content).toContain("describe('add'");
        expect(draft.content).toContain('TODO');
        expect(draft.notes.join(' ')).toMatch(/Nothing was run/);
    });

    it('reads only the added lines of a diff', () => {
        const diff = ['diff --git a/src/parse.ts b/src/parse.ts', '--- a/src/parse.ts', '+++ b/src/parse.ts', '@@ -1,2 +1,3 @@', ' export const old = 1;', '+export const parse = (value: string) => value;'].join('\n');
        const draft = draftTest(diff);
        expect(draft.subject).toBe('parse');
        expect(draft.fileName).toBe('src/parse.test.ts');
        expect(draft.notes.join(' ')).toMatch(/Only added lines/);
    });

    it('does not silently generate a green test when no function is visible', () => {
        const draft = draftTest('const answer = 42;', 'src/answer.ts');
        expect(draft.functions).toEqual([]);
        expect(draft.notes.join(' ')).toMatch(/No function was detected/);
        expect(draft.content).toContain("throw new Error('TODO");
    });

    it('keeps a JavaScript draft free of TypeScript syntax', () => {
        const draft = draftTest('export function add(a, b) { return a + b; }', 'src/add.js');
        expect(draft.fileName).toBe('src/add.test.js');
        expect(draft.content).not.toContain('as never');
    });
});

describe('mutation plan', () => {
    it('puts risky changed files first and ignores tests', () => {
        const targets = mutationTargets(['src/auth/login.ts', 'src/util/format.ts', 'src/auth/login.test.ts']);
        expect(targets[0]).toMatchObject({ file: 'src/auth/login.ts', confidence: 'medium' });
        expect(targets[0].reason).toMatch(/security/);
        expect(targets.some((target) => target.file === 'src/auth/login.test.ts')).toBe(false);
    });

    it('finds decisions on pasted lines', () => {
        const targets = mutationTargets(['src/checkout.ts'], 'if (total > 0 && paid) {\n    return total;\n}');
        expect(targets[0]).toMatchObject({ file: 'src/checkout.ts', line: 1, confidence: 'high' });
        expect(targets[0].operators).toEqual(expect.arrayContaining(['condition boundary', 'logical AND/OR', 'relational boundary']));
        expect(targets.some((target) => target.operators.includes('return value'))).toBe(true);
    });
});

describe('flaky tests', () => {
    it('names a flaky test when it fails then passes', () => {
        const events = [
            ...testRun('t1', 'bun test', 'FAIL src/a.test.ts\n  × parses input\n\nTests: 1 failed, 2 passed\nexit code 1', true, '2026-01-01T00:00:01.000Z'),
            ...testRun('t2', 'bun test', 'PASS src/a.test.ts\n  ✓ parses input\n\nTests: 3 passed\nexit code 0', false, '2026-01-01T00:00:02.000Z'),
        ];
        const index = flakyIndex(events);
        expect(index.available).toBe(true);
        expect(index.entries[0]).toMatchObject({ name: 'parses input', fails: 1, passes: 1, runs: 2, verdict: 'flaky' });
    });

    it('calls repeated failures repeats, not flakes', () => {
        const events = [
            ...testRun('t1', 'bun test', '× parses input\nTests: 1 failed\nexit code 1', true, '2026-01-01T00:00:01.000Z'),
            ...testRun('t2', 'bun test', '× parses input\nTests: 1 failed\nexit code 1', true, '2026-01-01T00:00:02.000Z'),
        ];
        expect(flakyIndex(events).entries[0]).toMatchObject({ name: 'parses input', fails: 2, passes: 0, verdict: 'repeated-failure' });
    });

    it('says unavailable rather than guessing from one run', () => {
        const events = testRun('t1', 'bun test', '× parses input\nTests: 1 failed\nexit code 1', true);
        expect(flakyIndex(events)).toMatchObject({ available: false, reason: expect.stringMatching(/Only one test run/) });
    });

    it('says unavailable when the reporter only gives counts', () => {
        const events = [
            ...testRun('t1', 'bun test', 'Tests: 1 failed, 2 passed\nexit code 1', true, '2026-01-01T00:00:01.000Z'),
            ...testRun('t2', 'bun test', 'Tests: 3 passed\nexit code 0', false, '2026-01-01T00:00:02.000Z'),
        ];
        expect(flakyIndex(events)).toMatchObject({ available: false, reason: expect.stringMatching(/name their tests/) });
    });

    it('reads pytest and go names', () => {
        expect(parseTestOutput('FAILED tests/test_a.py::test_x - boom\n1 failed, 2 passed', 'pytest').tests).toContainEqual({ name: 'tests/test_a.py::test_x', status: 'failed' });
        expect(parseTestOutput('--- FAIL: TestParse (0.00s)\n--- PASS: TestOther (0.00s)', 'go test').tests).toEqual([
            { name: 'TestParse', status: 'failed' },
            { name: 'TestOther', status: 'passed' },
        ]);
    });
});

describe('proof of fix', () => {
    it('reads strong fail and pass signals', () => {
        expect(outputSignal('Tests: 1 failed\nexit code 1')).toBe('failing');
        expect(outputSignal('Tests: 3 passed')).toBe('passing');
        expect(outputSignal('exit code 0')).toBe('passing');
        expect(outputSignal('looks fine')).toBe('unknown');
        expect(outputSignal('')).toBe('unknown');
    });

    it('proves a fix only with a failing before, a passing after and the same command', () => {
        const proof = assessProof({ beforeCommand: 'bun test src/a.test.ts', beforeOutput: 'exit code 1\nTests: 1 failed', afterCommand: 'bun test src/a.test.ts', afterOutput: 'exit code 0\nTests: 3 passed' });
        expect(proof).toMatchObject({ verdict: 'proven', sameCommand: true, signalBefore: 'failing', signalAfter: 'passing' });
        expect(proof.items.every((item) => item.done)).toBe(true);
    });

    it('stays partial when the commands differ and not-proven without evidence', () => {
        expect(assessProof({ beforeCommand: 'bun test a', beforeOutput: '1 failed', afterCommand: 'bun test b', afterOutput: '3 passed' }).verdict).toBe('partial');
        expect(assessProof(EMPTY_PROOF).verdict).toBe('not-proven');
    });
});

describe('adversarial checklist', () => {
    const emptyFlaky: FlakyIndex = { available: false, reason: null, runs: [], entries: [], failingRuns: 0 };

    it('adds checks that the evidence calls for', () => {
        const checks = adversarialChecks({
            changedFiles: ['src/auth/login.ts'],
            gaps: [{ file: 'src/auth/login.ts', matchedPath: 'src/auth/login.ts', pct: 40, delta: 40, status: 'below', match: 'exact' }],
            candidates: [],
            flaky: emptyFlaky,
            proof: assessProof(EMPTY_PROOF),
            mutations: mutationTargets(['src/auth/login.ts', 'src/app.ts']),
        });
        expect(checks.map((check) => check.id)).toEqual(expect.arrayContaining(['security', 'coverage-gap', 'proof', 'no-candidate', 'diff', 'boundaries', 'suite']));
    });

    it('always includes the baseline checks', () => {
        const checks = adversarialChecks({ changedFiles: ['docs/a.md'], gaps: [], candidates: [], flaky: emptyFlaky, proof: assessProof(EMPTY_PROOF), mutations: [] });
        expect(checks.map((check) => check.id)).toEqual(expect.arrayContaining(['no-code', 'diff', 'callers', 'errors', 'cleanup']));
    });
});
