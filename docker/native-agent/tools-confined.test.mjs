import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createTools, WRITE_TOOLS } from './tools.mjs';
import { applyHunks, parsePatch, PatchError } from './patch.mjs';
import { importsInSource, symbolMatcher, SymbolPatternError } from './code-search.mjs';
import { formatJsonValue, JsonQueryError, parseJsonPath, queryJson } from './json-query.mjs';

const env = { PATH: process.env.PATH, HOME: tmpdir() };
const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});

async function repo() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-confined-'));
    madeDirs.push(root);
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=Tester', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: root });
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'a.ts'), 'export function load() {\n  return 1;\n}\n');
    await writeFile(path.join(root, 'data.json'), JSON.stringify({ name: 'x', items: [{ id: 1, name: 'one' }, { id: 2, name: 'two' }], nested: { 'odd key': 3 } }, null, 2));
    await writeFile(path.join(root, 'notes.md'), '# notes\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=Tester', 'commit', '-q', '-m', 'files'], { cwd: root });
    await mkdir(path.join(root, '.scope'));
    return root;
}

const CHANGE = `--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 export function load() {
-  return 1;
+  return 2;
 }
+export const ready = true;
`;

const CREATE = `--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+export const a = 1;
+export const b = 2;
`;

const DELETE = `--- a/src/new.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const a = 1;
-export const b = 2;
`;

// ---- apply_patch -----------------------------------------------------------------------------------------------------

test('apply_patch previews, applies, creates and deletes, with a per-file summary', async () => {
    const root = await repo();
    const tools = createTools({ env, root });
    const before = await readFile(path.join(root, 'src', 'a.ts'), 'utf8');

    const dry = await tools.call('apply_patch', JSON.stringify({ patch: CHANGE, dry_run: true }));
    assert.equal(dry.ok, true, dry.output);
    assert.match(dry.output, /dry run, nothing written/);
    assert.match(dry.output, /src\/a\.ts: \+2 -1 \(1 hunk\)/);
    assert.equal(await readFile(path.join(root, 'src', 'a.ts'), 'utf8'), before, 'a dry run writes nothing');

    const applied = await tools.call('apply_patch', JSON.stringify({ patch: CHANGE }));
    assert.equal(applied.ok, true, applied.output);
    assert.match(applied.output, /Applied patch: 1 file\(s\), \+2 -1/);
    assert.equal(await readFile(path.join(root, 'src', 'a.ts'), 'utf8'), 'export function load() {\n  return 2;\n}\nexport const ready = true;\n');

    const created = await tools.call('apply_patch', JSON.stringify({ patch: CREATE }));
    assert.equal(created.ok, true, created.output);
    assert.match(created.output, /src\/new\.ts: \+2 -0 \(1 hunk, new file\)/);
    assert.equal(await readFile(path.join(root, 'src', 'new.ts'), 'utf8'), 'export const a = 1;\nexport const b = 2;\n');

    const deleted = await tools.call('apply_patch', JSON.stringify({ patch: DELETE }));
    assert.equal(deleted.ok, true, deleted.output);
    assert.match(deleted.output, /src\/new\.ts: \+0 -2 \(1 hunk, deleted\)/);
    await assert.rejects(readFile(path.join(root, 'src', 'new.ts')));
});

test('apply_patch is all or none: a bad hunk leaves every file untouched', async () => {
    const root = await repo();
    const tools = createTools({ env, root });
    const good = `--- a/notes.md\n+++ b/notes.md\n@@ -1 +1 @@\n-# notes\n+# changed\n`;
    const bad = `--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-not the real first line\n+replacement\n`;
    const result = await tools.call('apply_patch', JSON.stringify({ patch: `${good}${bad}` }));
    assert.equal(result.ok, false);
    assert.match(result.output, /does not match the file/);
    assert.equal(await readFile(path.join(root, 'notes.md'), 'utf8'), '# notes\n');
    assert.match(await readFile(path.join(root, 'src', 'a.ts'), 'utf8'), /return 1/);
});

test('apply_patch confines paths, refuses .git/.scope and caps the patch size', async () => {
    const root = await repo();
    const tools = createTools({ env, root });
    for (const target of ['../escape.ts', '.git/config', '.scope/x.ts']) {
        const patch = `--- /dev/null\n+++ b/${target}\n@@ -0,0 +1 @@\n+x\n`;
        const result = await tools.call('apply_patch', JSON.stringify({ patch }));
        assert.equal(result.ok, false, target);
    }
    assert.equal((await tools.call('apply_patch', JSON.stringify({ patch: 'x'.repeat(512_001) }))).ok, false);
    assert.match((await tools.call('apply_patch', JSON.stringify({ patch: 'x'.repeat(512_001) }))).output, /limit is 512000/);
    assert.equal((await tools.call('apply_patch', JSON.stringify({ patch: '' }))).ok, false);
    assert.equal((await tools.call('apply_patch', JSON.stringify({ patch: 'not a diff' }))).ok, false);
    // A new-file patch never overwrites an existing file.
    const overwrite = `--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1 @@\n+x\n`;
    assert.match((await tools.call('apply_patch', JSON.stringify({ patch: overwrite }))).output, /already exists/);
});

test('patch.mjs parses and applies a diff, and reports malformed hunks', () => {
    const [file] = parsePatch(CHANGE);
    assert.equal(file.oldPath, 'src/a.ts');
    assert.equal(file.newPath, 'src/a.ts');
    assert.equal(file.hunks.length, 1);
    assert.deepEqual(applyHunks('export function load() {\n  return 1;\n}\n', file.hunks), {
        text: 'export function load() {\n  return 2;\n}\nexport const ready = true;\n',
        added: 2,
        removed: 1,
    });
    assert.throws(() => parsePatch('not a diff'), PatchError);
    assert.throws(() => applyHunks('other\n', file.hunks), PatchError);
    assert.throws(() => applyHunks('a\n', parsePatch('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n')[0].hunks), PatchError, 'hunk line counts must match');
    // No trailing newline is preserved when the file had none.
    assert.equal(applyHunks('a', [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, lines: [{ type: 'remove', text: 'a' }, { type: 'add', text: 'b' }] }]).text, 'b');
});

// ---- symbol_search ---------------------------------------------------------------------------------------------------

test('symbol_search finds definitions and references, repo-relative and bounded', async () => {
    const root = await repo();
    await writeFile(path.join(root, 'src', 'uses.ts'), 'const a = load();\nconst loader = 1;\npreload();\n');
    const tools = createTools({ env, root });

    const definitions = await tools.call('symbol_search', JSON.stringify({ pattern: 'load', kind: 'definition' }));
    assert.equal(definitions.ok, true, definitions.output);
    assert.match(definitions.output, /src\/a\.ts:1: export function load/);
    assert.doesNotMatch(definitions.output, /uses\.ts/);

    const references = await tools.call('symbol_search', JSON.stringify({ pattern: 'load', kind: 'reference' }));
    assert.match(references.output, /src\/a\.ts:1:/);
    assert.match(references.output, /uses\.ts:1:/);
    assert.doesNotMatch(references.output, /loader|preload/, 'reference is whole-token');

    const any = await tools.call('symbol_search', JSON.stringify({ pattern: 'load[A-Za-z]*' }));
    assert.match(any.output, /src\/uses\.ts:2: const loader/);

    const capped = await tools.call('symbol_search', JSON.stringify({ pattern: 'load', max_results: 1 }));
    assert.equal(capped.output.trim().split('\n').length, 2, 'one header and one hit');
    assert.match(capped.output, /^1\+ match/);
});

test('symbol_search refuses bad regexes, bad kinds, escapes and oversized caps', async () => {
    const root = await repo();
    const tools = createTools({ env, root });
    assert.match((await tools.call('symbol_search', JSON.stringify({ pattern: '[' }))).output, /not a valid regular expression/);
    assert.match((await tools.call('symbol_search', JSON.stringify({ pattern: 'x', kind: 'nope' }))).output, /kind must be/);
    assert.equal((await tools.call('symbol_search', JSON.stringify({ pattern: 'x', max_results: 0 }))).ok, false);
    assert.equal((await tools.call('symbol_search', JSON.stringify({ pattern: 'x', max_results: 201 }))).ok, false);
    assert.equal((await tools.call('symbol_search', JSON.stringify({ pattern: 'x', path: '../outside' }))).ok, false);
    assert.equal((await tools.call('symbol_search', JSON.stringify({ pattern: 'x'.repeat(301) }))).ok, false);
});

test('symbol matchers and import extraction are pure and language-aware', () => {
    assert.equal(symbolMatcher('load', 'reference').test('const loader = 1;'), false);
    assert.equal(symbolMatcher('load', 'reference').test('const a = load();'), true);
    assert.equal(symbolMatcher('load', 'definition').test('export function load() {'), true);
    assert.equal(symbolMatcher('load', 'definition').test('  load();'), false);
    assert.throws(() => symbolMatcher('(', 'any'), SymbolPatternError);

    assert.deepEqual(importsInSource('import x from "y";\nimport "side";\nconst z = require("w");\n', 'js').map((entry) => entry.line), [1, 2, 3]);
    assert.deepEqual(importsInSource('import os\nfrom a.b import c\n', 'py').map((entry) => entry.line), [1, 2]);
    assert.deepEqual(importsInSource('package x\n\nimport (\n\t"fmt"\n\t"os"\n)\n', 'go').map((entry) => entry.line), [3, 4, 5]);
    assert.deepEqual(importsInSource('class A:\n    pass\n', 'py'), []);
    assert.deepEqual(importsInSource('whatever\n', 'unknown'), []);
});

// ---- json_query ------------------------------------------------------------------------------------------------------

test('json_query reads dot/bracket paths, with clear errors and a bounded output', async () => {
    const root = await repo();
    const tools = createTools({ env, root });
    const at = async (jsonPath, extra = {}) => tools.call('json_query', JSON.stringify({ path: 'data.json', json_path: jsonPath, ...extra }));

    assert.match((await at('$.items[1].name')).output, /"two"/);
    assert.match((await at('items[0].id')).output, /^data\.json items\[0\]\.id:\n1$/m);
    assert.match((await at('nested["odd key"]')).output, /\n3$/);
    assert.match((await at('$')).output, /"name": "x"/);

    assert.match((await at('nope')).output, /has no key "nope"; keys: name, items, nested/);
    assert.match((await at('items[9]')).output, /has 2 item\(s\); index 9 is out of range/);
    assert.match((await at('name.first')).output, /is not an object/);
    assert.match((await at('$.items[')).output, /unclosed "\["/);

    await writeFile(path.join(root, 'big.json'), JSON.stringify({ rows: Array.from({ length: 200 }, (_, id) => ({ id, label: 'x'.repeat(20) })) }));
    const truncated = await tools.call('json_query', JSON.stringify({ path: 'big.json', json_path: '$.rows', max_chars: 200 }));
    assert.match(truncated.output, /more characters/);
    assert.equal((await tools.call('json_query', JSON.stringify({ path: 'big.json', max_chars: 10 }))).ok, false);

    await writeFile(path.join(root, 'broken.json'), '{ "a": }');
    assert.match((await tools.call('json_query', JSON.stringify({ path: 'broken.json' }))).output, /is not valid JSON/);
    assert.match((await tools.call('json_query', JSON.stringify({ path: 'notes.md' }))).output, /is not valid JSON/);
    assert.equal((await tools.call('json_query', JSON.stringify({ path: '../data.json' }))).ok, false);
    assert.equal((await tools.call('json_query', JSON.stringify({ path: 'src' }))).ok, false);
});

test('json path parsing and formatting are pure', () => {
    assert.deepEqual(parseJsonPath('$'), []);
    assert.deepEqual(parseJsonPath(''), []);
    assert.deepEqual(parseJsonPath('$.a.b[0]["c d"]'), ['a', 'b', 0, 'c d']);
    assert.deepEqual(parseJsonPath('a[2].b'), ['a', 2, 'b']);
    assert.throws(() => parseJsonPath('a['), JsonQueryError);
    assert.throws(() => parseJsonPath('a[x]'), JsonQueryError);
    assert.equal(queryJson({ a: [{ b: 1 }] }, ['a', 0, 'b']), 1);
    assert.throws(() => queryJson({}, ['missing']), JsonQueryError);
    assert.equal(formatJsonValue({ a: 1 }, 100), '{\n  "a": 1\n}');
    assert.match(formatJsonValue({ a: 'x'.repeat(50) }, 20), /more characters/);
});

// ---- file_outline ----------------------------------------------------------------------------------------------------

test('file_outline lists imports and symbols, confined and bounded', async () => {
    const root = await repo();
    await writeFile(path.join(root, 'src', 'b.py'), 'import os\nfrom a import B\n\nclass Store:\n    def load(self):\n        pass\n');
    const tools = createTools({ env, root });

    const python = await tools.call('file_outline', JSON.stringify({ path: 'src/b.py' }));
    assert.equal(python.ok, true, python.output);
    assert.match(python.output, /^src\/b\.py \(7 lines\)/);
    assert.match(python.output, /imports \(2\):\n  1: import os\n  2: from a import B/);
    assert.match(python.output, /symbols \(2\):\n  4: class Store\n  5: function load/);

    const typescript = await tools.call('file_outline', JSON.stringify({ path: 'src/a.ts' }));
    assert.match(typescript.output, /1: function load/);

    assert.match((await tools.call('file_outline', JSON.stringify({ path: 'notes.md' }))).output, /No outline for this file type/);
    assert.equal((await tools.call('file_outline', JSON.stringify({ path: '../a.ts' }))).ok, false);
    assert.equal((await tools.call('file_outline', JSON.stringify({ path: 'src' }))).ok, false);
});

// ---- git_blame (existing tool, bounded and read-only) ----------------------------------------------------------------

test('git_blame blames one range, read-only, and refuses bad paths and ranges', async () => {
    const root = await repo();
    const tools = createTools({ env, root, readOnly: true });
    const blamed = await tools.call('git_blame', JSON.stringify({ path: 'src/a.ts', start: 2, end: 2 }));
    assert.equal(blamed.ok, true, blamed.output);
    assert.match(blamed.output, /Tester/);
    assert.equal(blamed.output.trim().split('\n').length, 1);
    for (const args of [{ path: 'src/a.ts', start: 1, end: 900 }, { path: '../a.ts' }, { path: '.git/config' }, { path: 'src' }]) {
        assert.equal((await tools.call('git_blame', JSON.stringify(args))).ok, false, JSON.stringify(args));
    }
});

// ---- registration ----------------------------------------------------------------------------------------------------

test('the new tools are registered, apply_patch is a write tool, and the rest work read-only', () => {
    const readOnly = createTools({ env, root: tmpdir(), readOnly: true });
    for (const name of ['symbol_search', 'json_query', 'file_outline', 'git_blame']) assert.ok(readOnly.names.includes(name), name);
    assert.ok(!readOnly.names.includes('apply_patch'));
    assert.ok(WRITE_TOOLS.includes('apply_patch'));
    const narrow = createTools({ env, root: tmpdir(), enabled: ['apply_patch', 'json_query'] });
    assert.deepEqual([...narrow.names].sort(), ['apply_patch', 'json_query']);
});
