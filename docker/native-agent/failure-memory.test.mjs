import assert from 'node:assert/strict';
import test from 'node:test';
import { FailureMemory, RISKY_TOOLS, failureWarning, findSimilarFailures, readFailureMemory } from './failure-memory.mjs';

const entries = [
    { id: 'lock', title: 'Deleting the lockfile breaks installs', detail: 'package-lock.json must be regenerated, never deleted', paths: ['package-lock.json'], tools: ['delete_file'] },
    { id: 'migrate', title: 'Migrations need a rollback', detail: 'A schema migration ran without a rollback plan and blocked deploys', paths: ['migrations/'], tools: ['run_command'] },
    { id: 'unrelated', title: 'Flaky browser test', detail: 'The screenshot test times out on CI', paths: [], tools: [] },
];

test('the failure memory is parsed from JSON, bounded and never trusted blindly', () => {
    const parsed = readFailureMemory({ AGENT_FAILURE_MEMORY: JSON.stringify([{ id: 'a', title: 'T', detail: 'D', paths: ['a.ts'] }, null, 'x', { title: 'only title' }]) });
    assert.deepEqual(parsed.map((entry) => entry.id), ['a', 'failure-2']);
    assert.deepEqual(readFailureMemory({ AGENT_FAILURE_MEMORY: '{not json' }), []);
    assert.deepEqual(readFailureMemory({ AGENT_FAILURE_MEMORY: JSON.stringify({ nope: true }) }), []);
    assert.equal(readFailureMemory({ AGENT_FAILURE_MEMORY: JSON.stringify(Array.from({ length: 40 }, (_, index) => ({ title: `t${index}` }))) }).length, 20);
    const long = readFailureMemory({ AGENT_FAILURE_MEMORY: JSON.stringify([{ title: 'x'.repeat(500), detail: 'y'.repeat(2000), paths: Array.from({ length: 9 }, () => 'p') }]) });
    assert.equal(long[0].title.length, 200);
    assert.equal(long[0].paths.length, 5);
});

test('a similar failure matches by path, by tool and by words', () => {
    const byPath = findSimilarFailures(entries, { tool: 'delete_file', paths: ['package-lock.json'], context: 'delete_file {"path":"package-lock.json"}' });
    assert.equal(byPath[0].id, 'lock');
    assert.equal(byPath[0].reason, 'same path');
    const byTool = findSimilarFailures(entries, { tool: 'run_command', paths: [], context: 'run_command migrations' });
    assert.ok(byTool.some((match) => match.id === 'migrate'));
    assert.deepEqual(findSimilarFailures(entries, { tool: 'read_file', paths: ['src/a.ts'], context: 'read_file src/a.ts' }), []);
    assert.ok(findSimilarFailures(entries, { context: 'the screenshot test times out on ci' }).some((match) => match.id === 'unrelated'));
});

test('a warning is short and names the memory it came from', () => {
    const text = failureWarning(findSimilarFailures(entries, { tool: 'delete_file', paths: ['package-lock.json'], context: 'delete' }));
    assert.match(text, /Before you act/);
    assert.match(text, /Deleting the lockfile breaks installs/);
    assert.match(text, /memory lock/);
    assert.ok(text.length <= 700);
    assert.equal(failureWarning([]), null);
});

test('a warning is injected before a risky call, once per memory, and never for a read', () => {
    const memory = new FailureMemory(entries);
    const first = memory.warningsFor([{ name: 'delete_file', args: { path: 'package-lock.json' } }], { step: 2 });
    assert.ok(first);
    assert.deepEqual(first.matches.map((match) => match.id), ['lock']);
    assert.equal(memory.warningsFor([{ name: 'delete_file', args: { path: 'package-lock.json' } }], { step: 3 }), null);
    assert.equal(memory.warningsFor([{ name: 'read_file', args: { path: 'package-lock.json' } }]), null);
    assert.equal(new FailureMemory([]).warningsFor([{ name: 'delete_file', args: { path: 'package-lock.json' } }]), null);
    assert.equal(memory.injected.length, 1);
    assert.ok(RISKY_TOOLS.has('apply_patch'));
});
