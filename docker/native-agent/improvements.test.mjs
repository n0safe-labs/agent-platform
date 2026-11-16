import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { runAgent } from './agent-loop.mjs';
import { mergeStructure, progressNote, structuredSpan } from './context.mjs';
import { createRepoMapCache, repoMapFingerprint } from './repo-map-cache.mjs';
import { renderContractRepair } from './task-contract.mjs';
import { renderTargetedChecks, selectChecks } from './test-checks.mjs';
import { renderChangeSummary } from './turn-summary.mjs';
import { createTools } from './tools.mjs';

const answer = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });
const call = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const env = { PATH: process.env.PATH, HOME: tmpdir() };
const base = { model: 'm', baseUrl: 'http://r/v1', sleepImpl: async () => {} };

const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});
async function workspace(files = {}) {
    const root = await mkdtemp(path.join(tmpdir(), 'native-improve-'));
    madeDirs.push(root);
    for (const [name, content] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(root, name)), { recursive: true });
        await writeFile(path.join(root, name), content);
    }
    return root;
}

/** Scripted model: every request body is recorded. */
function model(steps, seen = []) {
    return async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        const next = steps.shift();
        if (!next) throw new Error('no more scripted responses');
        return json(next);
    };
}

const collector = () => {
    const notices = [];
    return { notices, emit: { delta() {}, toolStart() {}, toolEnd() {}, notice: (note) => notices.push(note) } };
};

const writeCall = (id, file, marker) => call(id, 'write_file', { path: file, content: marker });

test('structuredSpan keeps decisions, touched files and unresolved errors, bounded', () => {
    const span = [{ role: 'system', content: 's' }];
    for (let index = 0; index < 10; index++) {
        span.push({ role: 'assistant', content: `decision ${index} ${'x'.repeat(500)}`, tool_calls: [{ id: `w${index}`, function: { name: 'write_file', arguments: JSON.stringify({ path: `src/f${index}.ts`, content: 'x' }) } }] });
        span.push({ role: 'tool', tool_call_id: `w${index}`, content: index < 3 ? `ERROR: write failed ${index}` : 'ok' });
    }
    span.push({ role: 'assistant', content: 'read a file', tool_calls: [{ id: 'r0', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/read.ts' }) } }] });
    const structure = structuredSpan(span);
    assert.equal(structure.decisions.length, 6);
    assert.match(structure.decisions.at(-1), /^read a file/);
    assert.equal(structure.files.length, 10);
    assert.ok(structure.files.includes('src/f0.ts'));
    assert.equal(structure.errors.length, 3);
    assert.ok(structure.errors.every((entry) => entry.startsWith('ERROR: write failed')));
    const note = progressNote('the summary forgot everything', null, null, structure);
    assert.match(note, /Structured state[\s\S]*Decisions carried over:[\s\S]*decision 5/);
    assert.match(note, /Files touched:\n`src\/f0\.ts`/);
    assert.match(note, /Errors seen \(check whether they were fixed\):[\s\S]*ERROR: write failed 2/);
    assert.ok(!note.includes('src/read.ts'), 'a read is not a change');
});

test('mergeStructure accumulates across compactions and stays bounded', () => {
    const first = mergeStructure({ decisions: ['a'], files: ['src/a.ts'], errors: ['ERROR: one'] }, { decisions: ['b'], files: ['src/b.ts'], errors: [] });
    assert.deepEqual(first, { decisions: ['a', 'b'], files: ['src/a.ts', 'src/b.ts'], errors: ['ERROR: one'] });
    const many = mergeStructure({ decisions: Array.from({ length: 6 }, (_, i) => `d${i}`), files: Array.from({ length: 20 }, (_, i) => `f${i}`), errors: Array.from({ length: 5 }, (_, i) => `e${i}`) }, { decisions: ['new'], files: ['extra'], errors: ['new error'] });
    assert.equal(many.decisions.length, 6);
    assert.equal(many.decisions.at(-1), 'new');
    assert.equal(many.files.length, 20);
    assert.equal(many.files.at(-1), 'extra');
    assert.equal(many.errors.at(-1), 'new error');
});

test('repo map cache reuses a map until the fingerprint changes, bounded in size', async () => {
    const cache = createRepoMapCache({ limit: 2 });
    let builds = 0;
    const build = async () => `map-${++builds}`;
    assert.deepEqual(await cache.lookup('3:400', 'head:10:0', build), { value: 'map-1', cached: false });
    assert.deepEqual(await cache.lookup('3:400', 'head:10:0', build), { value: 'map-1', cached: true });
    assert.equal(builds, 1);
    assert.deepEqual(await cache.lookup('3:400', 'head:11:0', build), { value: 'map-2', cached: false });
    assert.deepEqual(await cache.lookup('2:100', 'head:11:0', build), { value: 'map-3', cached: false });
    await cache.lookup('4:50', 'head:11:0', build);
    assert.equal(cache.size, 2);
    assert.deepEqual(await cache.lookup('3:400', 'head:11:0', build), { value: 'map-5', cached: false }, 'the oldest key was evicted');
});

test('repoMapFingerprint is keyed by base commit, file count and the agent writes', async () => {
    const stamp = await repoMapFingerprint('/any', { writes: 2, head: async () => 'abc123', count: async () => 42 });
    assert.equal(stamp, 'abc123:42:2');
    assert.equal(await repoMapFingerprint('/any', { head: async () => { throw new Error('no git'); }, count: async () => 0 }), 'nogit:0:0');
});

test('the loop serves a repeated repo_map from cache and rebuilds after a write', async () => {
    const root = await workspace({ 'src/a.ts': 'export const a = 1;\n' });
    const inner = createTools({ root, env });
    let mapCalls = 0;
    const tools = {
        definitions: inner.definitions,
        call: async (name, args) => {
            if (name === 'repo_map') mapCalls += 1;
            return inner.call(name, args);
        },
    };
    const seen = [];
    const { notices, emit } = collector();
    const result = await runAgent({
        ...base, prompt: 'look around', tools, emit, selfCheck: false, workspaceRoot: root,
        fetchImpl: model([call('m1', 'repo_map', { depth: 2 }), call('m2', 'repo_map', { depth: 2 }), writeCall('w1', 'src/a.ts', 'export const a = 2;\n'), call('m3', 'repo_map', { depth: 2 }), answer('done')], seen),
    });
    assert.equal(mapCalls, 2, 'one build, one cache hit, one rebuild after the write');
    assert.ok(notices.some((note) => note.kind === 'repo_map_cached'));
    assert.equal(result.summary, 'done');
});

test('renderContractRepair states every unmet check in one bounded note', () => {
    const note = renderContractRepair({
        results: [
            { check: { type: 'file_contains', path: 'calc.py', text: 'return a + b' }, status: 'failed', detail: 'not found' },
            { check: { type: 'command', command: 'npm test' }, status: 'passed', detail: 'exit 0' },
            { check: { type: 'manual', text: 'a person reviewed the migration' }, status: 'manual' },
        ],
    });
    assert.match(note, /one corrective turn/);
    assert.match(note, /FAIL `calc\.py` contains "return a \+ b" \(not found\)/);
    assert.match(note, /MANUAL \(only a person can settle it; say so\) a person reviewed the migration/);
    assert.doesNotMatch(note, /npm test/);
});

test('the loop takes one corrective turn on an unmet contract, then states what remains', async () => {
    const root = await workspace({ 'calc.py': 'def add(a, b):\n    return a - b\n' });
    const seen = [];
    const { notices, emit } = collector();
    const contract = { goal: 'fix add', acceptanceChecks: [{ type: 'file_contains', path: 'calc.py', text: 'return a + b' }] };
    const result = await runAgent({
        ...base, prompt: 'fix add', tools: createTools({ root, env }), emit, contract, workspaceRoot: root, selfCheck: false,
        fetchImpl: model([answer('Fixed it, trust me.'), answer('Still cannot make the check pass.')], seen),
    });
    assert.equal(seen.length, 2, 'the answer and the corrective turn');
    assert.ok(seen[1].messages.some((message) => message.role === 'user' && /The task contract is not satisfied yet/.test(message.content)));
    assert.ok(notices.some((note) => note.kind === 'contract_unmet' && note.remaining === 1));
    assert.match(result.summary, /Unmet acceptance checks remain: FAIL/);
    assert.match(result.summary, /Contract checks[\s\S]*FAIL/);
});

test('a satisfied contract needs no corrective turn', async () => {
    const root = await workspace({ 'calc.py': 'def add(a, b):\n    return a + b\n' });
    const seen = [];
    const contract = { goal: 'verify add', acceptanceChecks: [{ type: 'file_contains', path: 'calc.py', text: 'return a + b' }] };
    const result = await runAgent({ ...base, prompt: 'verify', tools: createTools({ root, env }), emit: collector().emit, contract, workspaceRoot: root, selfCheck: false, fetchImpl: model([answer('Verified.')], seen) });
    assert.equal(seen.length, 1);
    assert.doesNotMatch(result.summary, /Unmet acceptance checks/);
    assert.match(result.summary, /Contract checks[\s\S]*PASS/);
});

test('renderChangeSummary lists statuses and diff stat, bounded', () => {
    assert.equal(renderChangeSummary({}), '');
    assert.equal(renderChangeSummary({ entries: [] }), '');
    const entries = Array.from({ length: 30 }, (_, i) => ({ status: 'M', path: `src/f${i}.ts` }));
    const note = renderChangeSummary({ entries, stat: 'src/a.ts | 4 ++--\n1 file changed, 2 insertions(+), 2 deletions(-)' });
    assert.match(note, /^\[platform note\] Working tree changes so far/);
    assert.match(note, /`M` src\/f0\.ts/);
    assert.match(note, /… and 15 more/);
    assert.match(note, /diff stat:[\s\S]*1 file changed/);
    assert.ok(note.length <= 1601);
    assert.ok(!note.includes('src/f20.ts'));
});

test('the loop injects one change summary and refreshes it after a write', async () => {
    const root = await workspace({ 'src/a.ts': 'export const a = 1;\n' });
    const seen = [];
    let calls = 0;
    const changedFiles = async () => {
        calls += 1;
        return calls === 1 ? [{ status: 'M', path: 'src/a.ts' }] : [{ status: 'M', path: 'src/a.ts' }, { status: 'M', path: 'src/b.ts' }];
    };
    const result = await runAgent({
        ...base, prompt: 'work', tools: createTools({ root, env }), emit: collector().emit, selfCheck: false, workspaceRoot: root, changedFiles,
        fetchImpl: model([writeCall('w1', 'src/b.ts', 'export const b = 1;\n'), answer('done')], seen),
    });
    const notes = (body) => body.messages.filter((message) => message.role === 'user' && String(message.content ?? '').startsWith('[platform note] Working tree changes so far'));
    assert.equal(notes(seen[0]).length, 1);
    assert.match(notes(seen[0])[0].content, /src\/a\.ts/);
    assert.equal(notes(seen[1]).length, 1, 'the note is replaced, not appended again');
    assert.match(notes(seen[1])[0].content, /src\/b\.ts/);
    assert.match(result.summary, /^done\n\n---\n\*\*Changed files\*\*/);
});

test('selectChecks prefers the covering test, excludes installs, builds and CI-only guesses', () => {
    const commands = [
        { kind: 'build', command: 'npm run build', where: '.' },
        { kind: 'lint', command: 'npm run lint', where: '.' },
        { kind: 'test', command: 'npm test', where: '.' },
        { kind: 'test', command: 'npm install && npm test', where: '.' },
        { kind: 'test', command: 'cd apps/web && npm test', where: 'apps/web' },
        { kind: 'test', command: 'playwright test', where: 'ci:.github/workflows/ci.yml' },
    ];
    const chosen = selectChecks(commands, ['apps/web/src/a.ts'], { max: 2 });
    assert.deepEqual(chosen.map((entry) => entry.command), ['cd apps/web && npm test', 'npm test']);
    assert.deepEqual(selectChecks(commands, ['apps/web/src/a.ts'], { max: 1 }).map((entry) => entry.command), ['cd apps/web && npm test']);
    assert.equal(selectChecks(commands, [], { max: 2 }).length, 2);
});

test('renderTargetedChecks reports each command with its exit and a bounded tail', () => {
    const note = renderTargetedChecks({ results: [{ command: 'npm test', kind: 'test', code: 0, output: 'all good\n8 passing' }, { command: 'tsc --noEmit', kind: 'typecheck', code: 2, output: 'error TS1\n' }] });
    assert.match(note, /no dependencies were installed/);
    assert.match(note, /`npm test` → exit 0[\s\S]*8 passing/);
    assert.match(note, /`tsc --noEmit` → exit 2[\s\S]*error TS1/);
    assert.equal(renderTargetedChecks({ results: [] }), '');
});

test('the self-check runs inferred checks on the changed checkout and reports them', async () => {
    const root = await workspace({ 'package.json': JSON.stringify({ name: 'tmp-check', scripts: { test: 'true' } }), 'calc.py': 'def add(a, b):\n    return a - b\n' });
    const seen = [];
    const { notices, emit } = collector();
    const result = await runAgent({
        ...base, prompt: 'fix add', tools: createTools({ root, env }), emit, workspaceRoot: root,
        changedFiles: async () => [{ status: 'M', path: 'calc.py' }],
        fetchImpl: model([writeCall('w1', 'calc.py', 'def add(a, b):\n    return a + b\n'), answer('first'), answer('second')], seen),
    });
    assert.match(result.summary, /^second\n/);
    assert.match(seen[2].messages.at(-1).content, /Targeted checks the platform ran[\s\S]*`npm test` → exit 0/);
    assert.ok(notices.some((note) => note.kind === 'targeted_checks' && note.ran === 1 && note.failed === 0));
});
