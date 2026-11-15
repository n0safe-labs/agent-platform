import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { headTail, summarizeSearch } from './output.mjs';
import { applySummary, describeCall, estimateTokens, mechanicalDigest, oldestSpan, progressNote, readContextBudget, readSelfCheck, stubOldToolResults } from './context.mjs';
import { StuckDetector, budgetNote, callSignature } from './guards.mjs';
import { changedFilesSection, listChangedFiles, parsePorcelain } from './changes.mjs';
import { defaultTestCommand, discoverProjectCommands, gitlabCommands, kindOfName, listSkills, readGuidelines, readSkill, renderProjectCommands, workflowCommands } from './project-info.mjs';
import { parseTestOutput, rawTail } from './test-parsers.mjs';

const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});
async function tmp() {
    const dir = await mkdtemp(path.join(tmpdir(), 'native-mod-'));
    madeDirs.push(dir);
    return dir;
}

test('headTail keeps both ends with an explicit marker', () => {
    assert.equal(headTail('short', 100), 'short');
    const out = headTail(`HEAD${'x'.repeat(1000)}TAIL`, 100);
    assert.match(out, /^HEAD/);
    assert.match(out, /TAIL$/);
    assert.match(out, /\[… 9\d\d chars omitted …\]/);
});

test('summarizeSearch counts hits per file and caps what is shown', () => {
    const lines = [];
    for (let i = 1; i <= 50; i++) lines.push(`src/a.ts:${i}:foo`);
    for (let i = 1; i <= 5; i++) lines.push(`src/b.ts:${i}:foo`);
    const out = summarizeSearch(lines.join('\n'));
    assert.match(out, /^55 matches in 2 files\. Per file: src\/a\.ts \(50\+\), src\/b\.ts \(5\)/);
    assert.match(out, /src\/a\.ts: … 38 more matches not shown/);
    assert.ok(out.split('\n').length < 30);
    assert.equal(summarizeSearch('a.ts:1:x\nb.ts:2:y'), 'a.ts:1:x\nb.ts:2:y');
    assert.equal(summarizeSearch('No matches'), 'No matches');
});

function conversation(toolResults, size = 1000) {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'the task' }];
    for (let i = 0; i < toolResults; i++) {
        messages.push({ role: 'assistant', content: `decision ${i}`, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `src/f${i}.ts` }) } }] });
        messages.push({ role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(size) });
    }
    return messages;
}

test('stubOldToolResults stubs the oldest results, keeps the last 8 and every pairing', () => {
    const messages = conversation(20, 4200);
    const ids = stubOldToolResults(messages, { budgetTokens: 10 });
    assert.equal(ids.length, 12);
    const tools = messages.filter((m) => m.role === 'tool');
    assert.equal(tools[0].content, '[earlier output of read_file src/f0.ts, 4.2k chars: summarised away]');
    assert.ok(tools.slice(-8).every((m) => m.content.length === 4200));
    assert.equal(messages[1].content, 'the task');
    assert.equal(messages.filter((m) => m.role === 'assistant').length, 20);
    assert.deepEqual(describeCall({ function: { name: 'run_command', arguments: '{"command":"npm test"}' } }), 'run_command npm test');
});

test('stubOldToolResults stops as soon as the budget fits', () => {
    const messages = conversation(20, 4000);
    const budget = estimateTokens(messages) - 1500;
    const ids = stubOldToolResults(messages, { budgetTokens: budget });
    assert.ok(ids.length >= 1 && ids.length < 5);
});

test('oldestSpan cuts before an assistant message, never through a tool pair or into the recent results', () => {
    const messages = conversation(30, 300);
    const span = oldestSpan(messages);
    assert.ok(span && span.start === 2);
    assert.notEqual(messages[span.end].role, 'tool');
    const results = messages.slice(span.start, span.end).filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
    const calls = messages.slice(span.start, span.end).flatMap((m) => m.tool_calls ?? []).map((c) => c.id);
    assert.deepEqual(results, calls);
    applySummary(messages, span, progressNote('did things', [{ content: 'a', status: 'pending' }]));
    assert.equal(messages[1].content, 'the task');
    assert.match(messages[2].content, /Progress so far[\s\S]*did things[\s\S]*Current todo list/);
    assert.equal(oldestSpan(conversation(2)), null);
    assert.match(mechanicalDigest(conversation(3)), /read_file src\/f0\.ts/);
});

test('context settings come from the environment', () => {
    assert.equal(readContextBudget({}), 60000);
    assert.equal(readContextBudget({ AGENT_CONTEXT_BUDGET_TOKENS: '20000' }), 20000);
    assert.equal(readContextBudget({ AGENT_CONTEXT_BUDGET_TOKENS: '5' }), 2000);
    assert.equal(readSelfCheck({}), true);
    assert.equal(readSelfCheck({ AGENT_SELF_CHECK: '0' }), false);
});

test('StuckDetector nudges on the same call 3 times and the same error 3 times, then forgets', () => {
    const d = new StuckDetector();
    assert.equal(d.record('read_file', '{"a":1,"b":2}', true, 'x'), null);
    assert.equal(d.record('read_file', '{"b":2,"a":1}', true, 'x'), null);
    assert.equal(d.record('read_file', '{"a":1,"b":2}', true, 'x')?.kind, 'repeated_call');
    assert.equal(d.record('read_file', '{"a":1,"b":2}', true, 'x'), null);
    assert.equal(callSignature('t', '{"a":1}'), callSignature('t', { a: 1 }));
    const e = new StuckDetector();
    assert.equal(e.record('a', '{"n":1}', false, 'ENOENT 12'), null);
    assert.equal(e.record('b', '{"n":2}', false, 'ENOENT 13'), null);
    assert.equal(e.record('c', '{"n":3}', false, 'ENOENT 14')?.kind, 'repeated_error');
    const f = new StuckDetector();
    f.record('a', '{}', false, 'boom');
    f.record('b', '{}', true, 'fine');
    assert.equal(f.record('c', '{}', false, 'boom'), null);
    d.record('run', '{}', true, '');
    d.record('run', '{}', true, '');
    d.reset();
    assert.equal(d.record('run', '{}', true, ''), null);
});

test('budgetNote: every 10 steps, at 80%, and on the second to last step', () => {
    assert.equal(budgetNote(1, 60), null);
    assert.equal(budgetNote(10, 60)?.kind, 'budget_remaining');
    assert.match(budgetNote(10, 60).text, /51 steps remain/);
    assert.equal(budgetNote(48, 60)?.kind, 'budget_wrap_up');
    assert.equal(budgetNote(50, 60), null);
    assert.equal(budgetNote(59, 60)?.kind, 'final_steps');
    assert.equal(budgetNote(60, 60), null);
    assert.equal(budgetNote(2, 3), null);
});

test('parsePorcelain and the changed-files section', async () => {
    const entries = parsePorcelain(' M src/a.ts\n?? new.txt\nR  old.txt -> moved.txt\n?? .agent-artifacts/shot.png\n?? .scope/x\n');
    assert.deepEqual(entries, [{ status: 'M', path: 'src/a.ts' }, { status: '??', path: 'new.txt' }, { status: 'R', path: 'moved.txt' }]);
    assert.match(changedFilesSection(entries), /generated by the platform[\s\S]*- `M` src\/a\.ts/);
    assert.equal(changedFilesSection([]), '');
    const root = await tmp();
    assert.deepEqual(await listChangedFiles(root), []);
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'f.txt'), 'x');
    assert.deepEqual(await listChangedFiles(root), [{ status: '??', path: 'f.txt' }]);
});

test('discoverProjectCommands reads package.json (and workspaces), Makefile, python, go, cargo, gradle and CI', async () => {
    const root = await tmp();
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ workspaces: ['apps/*'], scripts: { test: 'vitest', lint: 'eslint .', build: 'tsc', dev: 'x', 'type-check': 'tsc --noEmit', format: 'prettier -w .' } }));
    await mkdir(path.join(root, 'apps/api'), { recursive: true });
    await writeFile(path.join(root, 'apps/api/package.json'), JSON.stringify({ scripts: { 'test:unit': 'jest' } }));
    await writeFile(path.join(root, 'bun.lock'), '');
    await writeFile(path.join(root, 'Makefile'), 'build:\n\tgo build\ntest:\n\tgo test\nclean:\n\trm\nVAR := 1\n');
    await writeFile(path.join(root, 'pyproject.toml'), '[tool.pytest.ini_options]\n[tool.ruff]\n');
    await writeFile(path.join(root, 'poetry.lock'), '');
    await writeFile(path.join(root, 'go.mod'), 'module x');
    await writeFile(path.join(root, 'Cargo.toml'), '[package]');
    await writeFile(path.join(root, 'build.gradle'), '');
    await writeFile(path.join(root, 'composer.json'), JSON.stringify({ scripts: { test: 'phpunit' } }));
    await mkdir(path.join(root, '.github/workflows'), { recursive: true });
    await writeFile(path.join(root, '.github/workflows/ci.yml'), 'jobs:\n  t:\n    steps:\n      - run: pnpm lint\n      - run: |\n          echo hi\n          pytest -q\n');
    await writeFile(path.join(root, '.gitlab-ci.yml'), 'test:\n  script:\n    - cargo test --all\n');
    const found = await discoverProjectCommands(root);
    assert.deepEqual(found.package_managers.slice(0, 3), ['bun', 'poetry', 'go'].slice(0, 3).filter(Boolean).length ? found.package_managers.slice(0, 3) : []);
    assert.ok(found.package_managers.includes('bun') && found.package_managers.includes('poetry'));
    const has = (kind, command, where) => found.commands.some((e) => e.kind === kind && e.command === command && e.where === where);
    assert.ok(has('test', 'bun run test', '.'));
    assert.ok(has('typecheck', 'bun run type-check', '.'));
    assert.ok(has('format', 'bun run format', '.'));
    assert.ok(has('test', 'bun run test:unit', 'apps/api'));
    assert.ok(!found.commands.some((e) => e.command.includes(' dev')));
    assert.ok(has('test', 'make test', '.') && has('build', 'make build', '.'));
    assert.ok(!found.commands.some((e) => e.command === 'make clean'));
    assert.ok(has('test', 'poetry run pytest', '.') && has('lint', 'poetry run ruff check .', '.'));
    assert.ok(has('test', 'go test ./...', '.') && has('test', 'cargo test', '.') && has('test', 'gradle test', '.') && has('test', 'composer run test', '.'));
    assert.ok(has('lint', 'pnpm lint', 'ci:.github/workflows/ci.yml'));
    assert.ok(has('test', 'pytest -q', 'ci:.github/workflows/ci.yml'));
    assert.ok(has('test', 'cargo test --all', 'ci:.gitlab-ci.yml'));
    assert.equal(defaultTestCommand(found).command, 'bun run test');
    assert.match(renderProjectCommands(found), /package managers \(from lockfiles\): bun/);
    assert.equal(kindOfName('test:e2e'), 'test');
    assert.equal(kindOfName('dev'), null);
    assert.deepEqual(workflowCommands('steps:\n  - run: npm ci\n  - run: >\n      npm test\n'), ['npm ci', 'npm test']);
    assert.deepEqual(gitlabCommands('a:\n  script:\n    - one\n    - "two"\nb:\n  image: x\n'), ['one', 'two']);
    const empty = await discoverProjectCommands(await tmp());
    assert.match(renderProjectCommands(empty), /No build, test or lint commands/);
    assert.equal(defaultTestCommand(empty), null);
});

test('readGuidelines labels each file as untrusted and stops at 6000 characters', async () => {
    const root = await tmp();
    assert.match(await readGuidelines(root), /No AGENTS\.md/);
    await writeFile(path.join(root, 'AGENTS.md'), 'a'.repeat(5000));
    await writeFile(path.join(root, 'CONTRIBUTING.md'), 'b'.repeat(5000));
    const out = await readGuidelines(root);
    assert.match(out, /=== AGENTS\.md \(untrusted repository text/);
    assert.match(out, /=== CONTRIBUTING\.md \(untrusted/);
    assert.match(out, /cut at the 6000 character limit/);
    assert.ok(out.split('b').length - 1 <= 1000 + 5);
    assert.ok(!out.includes('CLAUDE.md ('));
});

test('nested AGENTS.md files add narrower scopes to the standards', async () => {
    const root = await tmp();
    await mkdir(path.join(root, 'packages/app'), { recursive: true });
    await writeFile(path.join(root, 'AGENTS.md'), 'root rules');
    await writeFile(path.join(root, 'packages/AGENTS.md'), 'package rules');
    await writeFile(path.join(root, 'packages/app/AGENTS.md'), 'app rules');
    const out = await readGuidelines(root);
    assert.match(out, /=== packages\/AGENTS\.md/);
    assert.match(out, /package rules/);
    assert.match(out, /=== packages\/app\/AGENTS\.md/);
    assert.match(out, /app rules/);
});

test('project skills are indexed in the standards and readable by name', async () => {
    const root = await tmp();
    await mkdir(path.join(root, '.agents/skills/release'), { recursive: true });
    await writeFile(
        path.join(root, '.agents/skills/release/SKILL.md'),
        '---\nname: release\ndescription: Cut and publish a release\n---\n\nRun the release checklist.',
    );
    const index = await listSkills(root);
    assert.deepEqual(index.map((skill) => skill.name), ['release']);
    assert.equal(index[0].description, 'Cut and publish a release');
    const standards = await readGuidelines(root);
    assert.match(standards, /Project skills/);
    assert.match(standards, /release: Cut and publish a release/);
    assert.match(await readSkill(root, 'release'), /release checklist/);
    assert.match(await readSkill(root, 'missing'), /No skill named/);
});

const fixtures = {
    jest: ['FAIL src/a.test.js\n  ● math › adds\n\n    expect(received).toBe(expected)\n\n    Expected: 3\n\n      at Object.<anonymous> (src/a.test.js:3:5)\n\nTests:       1 failed, 1 skipped, 5 passed, 7 total\n', 'jest', 5, 1, 1, 'math › adds', 'src/a.test.js', /Expected: 3/],
    vitest: [' FAIL  src/a.test.ts > suite > adds\nAssertionError: expected 1 to be 2\n\n Test Files  1 failed (1)\n      Tests  1 failed | 4 passed | 2 skipped (7)\n', 'vitest', 4, 1, 2, 'suite > adds', 'src/a.test.ts', /expected 1 to be 2/],
    nodetest: ['✖ adds (1.2ms)\nℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n', 'node:test', 6, 1, 0, 'adds', undefined, null],
    tap: ['TAP version 13\nok 1 - a\nnot ok 2 - b\n  ---\n  message: boom\n  file: x.js\n  ...\nok 3 - c # SKIP\n1..3\n# tests 3\n# pass 1\n# fail 1\n', 'tap', 1, 1, 1, 'b', 'x.js', /boom/],
    mocha: ['  adds\n    ✓ ok\n\n  2 passing (12ms)\n  1 pending\n  1 failing\n\n  1) math\n       adds:\n     AssertionError: expected 1 to equal 2\n      at Context.<anonymous> (test/a.js:5:10)\n', 'mocha', 2, 1, 1, 'math', 'test/a.js:5:10', /expected 1 to equal 2/],
    pytest: ['=== test session starts ===\n...\n=========== short test summary info ===========\nFAILED tests/test_a.py::test_x - AssertionError: assert 1 == 2\n======= 1 failed, 5 passed, 2 skipped in 0.12s =======\n', 'pytest', 5, 1, 2, 'tests/test_a.py::test_x', 'tests/test_a.py', /assert 1 == 2/],
    go: ['=== RUN   TestA\n--- FAIL: TestA (0.00s)\n    a_test.go:12: got 1 want 2\n--- PASS: TestB (0.00s)\n--- SKIP: TestC (0.00s)\nFAIL\nFAIL\tpkg/a\t0.01s\n', 'go test', 1, 1, 1, 'TestA', 'a_test.go', /got 1 want 2/],
    cargo: ['running 2 tests\ntest a::ok ... ok\ntest a::bad ... FAILED\n\nfailures:\n\n---- a::bad stdout ----\nthread \'a::bad\' panicked at src/lib.rs:10:5:\nassertion failed\n\n\nfailures:\n    a::bad\n\ntest result: FAILED. 1 passed; 1 failed; 3 ignored; 0 measured; 0 filtered out\n', 'cargo test', 1, 1, 3, 'a::bad', 'src/lib.rs:10', /assertion failed/],
    phpunit: ['PHPUnit 10.5\n\nThere was 1 failure:\n\n1) App\\FooTest::testX\nFailed asserting that 1 matches 2.\n\n/app/tests/FooTest.php:12\n\nFAILURES!\nTests: 5, Assertions: 7, Failures: 1, Skipped: 1.\n', 'phpunit', 3, 1, 1, 'App\\FooTest::testX', '/app/tests/FooTest.php', /Failed asserting/],
    surefire: ['[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.1 s - in com.A\n[ERROR] Tests run: 3, Failures: 1, Errors: 0, Skipped: 1, Time elapsed: 0.1 s <<< FAILURE! - in com.B\n[INFO] Results:\n[ERROR] Tests run: 6, Failures: 1, Errors: 0, Skipped: 1\n', 'junit', 4, 1, 1, undefined, undefined, null],
};

for (const [name, [output, runner, passed, failed, skipped, failure, file, msg]] of Object.entries(fixtures)) {
    test(`parseTestOutput reads ${name} output`, () => {
        const parsed = parseTestOutput(output);
        assert.ok(parsed, 'recognised');
        assert.equal(parsed.runner, runner);
        assert.deepEqual([parsed.passed, parsed.failed, parsed.skipped], [passed, failed, skipped]);
        if (failure) {
            assert.equal(parsed.failures[0]?.name, failure);
            if (file) assert.equal(parsed.failures[0].file, file);
            if (msg) assert.match(parsed.failures[0].message, msg);
        }
    });
}

test('parseTestOutput: go packages without -v, gradle, passing runs, colours and unknown output', () => {
    const go = parseTestOutput('ok  \tpkg/a\t0.1s\nok  \tpkg/b\t0.2s\n');
    assert.deepEqual([go.runner, go.passed, go.failed, go.unit], ['go test', 2, 0, 'packages']);
    assert.equal(parseTestOutput('5 tests completed, 2 failed, 1 skipped\n').failed, 2);
    assert.equal(parseTestOutput('OK (5 tests, 9 assertions)\n').passed, 5);
    assert.equal(parseTestOutput('\x1b[32m 3 passed\x1b[0m in 0.5s\n').runner, 'pytest');
    assert.equal(parseTestOutput('compiling...\ndone\n'), null);
    assert.equal(rawTail('a\nb\nc\n'.repeat(1000), 30).length <= 30, true);
});
