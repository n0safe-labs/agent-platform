import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createTools, WRITE_TOOLS } from './tools.mjs';
import { STYLE_NAMES, parseToolList, styleTools } from './tool-styles.mjs';

// A login shell reads the user's own profile (which may change directory or print): the tests must not depend on it.
const env = { PATH: process.env.PATH, HOME: tmpdir() };

async function repo() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-tools-'));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: root });
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(root, 'README.md'), '# hi\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '-m', 'files'], { cwd: root });
    await mkdir(path.join(root, '.scope'));
    return root;
}

test('find_files finds by name and ignores .git', async () => {
    const tools = createTools({ env, root: await repo() });
    const found = await tools.call('find_files', JSON.stringify({ pattern: '*.ts' }));
    assert.equal(found.ok, true);
    assert.match(found.output, /src\/a\.ts/);
    assert.doesNotMatch(found.output, /\.git\//);
    assert.equal((await tools.call('find_files', JSON.stringify({ pattern: '*.nothing' }))).output, 'No files match');
    assert.equal((await tools.call('find_files', JSON.stringify({}))).ok, false);
});

test('delete_file and move_file stay inside the workspace and refuse directories, overwrites and .scope', async () => {
    const root = await repo();
    const tools = createTools({ env, root });
    assert.equal((await tools.call('move_file', JSON.stringify({ from: 'README.md', to: 'docs/README.md' }))).ok, true);
    assert.match(await readFile(path.join(root, 'docs', 'README.md'), 'utf8'), /# hi/);
    assert.equal((await tools.call('move_file', JSON.stringify({ from: 'src/a.ts', to: 'docs/README.md' }))).ok, false, 'no overwrite');
    assert.equal((await tools.call('move_file', JSON.stringify({ from: 'src/a.ts', to: '../outside.ts' }))).ok, false, 'no escape');
    assert.equal((await tools.call('move_file', JSON.stringify({ from: 'src', to: 'src2' }))).ok, false, 'no directories');
    assert.equal((await tools.call('delete_file', JSON.stringify({ path: 'src' }))).ok, false, 'no directories');
    assert.equal((await tools.call('delete_file', JSON.stringify({ path: '.git/HEAD' }))).ok, false, 'no .git');
    assert.equal((await tools.call('delete_file', JSON.stringify({ path: '.scope/x' }))).ok, false, '.scope is read-only');
    assert.equal((await tools.call('delete_file', JSON.stringify({ path: 'src/a.ts' }))).ok, true);
});

test('git_status and git_diff show the work so far, read-only', async () => {
    const root = await repo();
    const tools = createTools({ env, root });
    assert.match((await tools.call('git_status', '{}')).output, /No changes yet/);
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 2;\n');
    assert.match((await tools.call('git_status', '{}')).output, /M src\/a\.ts/);
    const diff = await tools.call('git_diff', JSON.stringify({ path: 'src/a.ts' }));
    assert.match(diff.output, /-export const a = 1;/);
    assert.match(diff.output, /\+export const a = 2;/);
    assert.match((await tools.call('git_diff', JSON.stringify({ stat_only: true }))).output, /1 file changed/);
    assert.equal((await tools.call('git_diff', JSON.stringify({ path: '../x' }))).ok, false);
});

test('todo_write returns a plan card with progress and the active step', async () => {
    const tools = createTools({ env, root: await repo() });
    const result = await tools.call('todo_write', JSON.stringify({ todos: [{ content: 'Read the code', status: 'completed' }, { content: 'Fix it', status: 'in_progress' }, { content: 'Run tests', status: 'pending' }, { content: '  ', status: 'pending' }] }));
    assert.equal(result.ok, true);
    assert.match(result.output, /1 of 3 done/);
    assert.deepEqual(result.card.progress, { done: 1, total: 3 });
    assert.deepEqual(result.card.checklist.map((entry) => [entry.done, entry.active]), [[true, false], [false, true], [false, false]]);
    assert.equal(result.card.key, 'plan');
    assert.equal((await tools.call('todo_write', JSON.stringify({ todos: [] }))).ok, false);
});

test('a read-only run has no file-changing tools, and an explicit list narrows the set', async () => {
    const root = await repo();
    const readOnly = createTools({ env, root, readOnly: true });
    const names = readOnly.definitions.map((definition) => definition.function.name);
    for (const name of WRITE_TOOLS) assert.ok(!names.includes(name), `${name} must not be offered`);
    assert.ok(names.includes('read_file') && names.includes('git_diff'));
    assert.match((await readOnly.call('write_file', JSON.stringify({ path: 'x', content: 'y' }))).output, /Unknown tool/);

    const narrow = createTools({ env, root, enabled: ['read_file', 'search'] });
    assert.deepEqual(narrow.definitions.map((definition) => definition.function.name).sort(), ['read_file', 'search']);
    assert.deepEqual(parseToolList('read_file, search,,Bad Name;x'), ['read_file', 'search']);
    assert.equal(parseToolList(''), null);
});

test('styles rename the tools and their arguments, and map calls back to the confined tools', async () => {
    assert.deepEqual(STYLE_NAMES.sort(), ['claude', 'native', 'opencode', 'vscode']);
    const root = await repo();
    for (const [style, edit, args] of [
        ['claude', 'Edit', { file_path: 'src/a.ts', old_string: 'a = 1', new_string: 'a = 3' }],
        ['opencode', 'edit', { filePath: 'src/a.ts', oldString: 'a = 1', newString: 'a = 3' }],
        ['vscode', 'replace_string_in_file', { filePath: 'src/a.ts', oldString: 'a = 1', newString: 'a = 3' }],
    ]) {
        await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
        const tools = styleTools(createTools({ env, root }), style);
        const definition = tools.definitions.find((entry) => entry.function.name === edit);
        assert.ok(definition, `${style} offers ${edit}`);
        assert.deepEqual(Object.keys(definition.function.parameters.properties).sort(), Object.keys(args).sort());
        assert.deepEqual([...definition.function.parameters.required].sort(), Object.keys(args).sort());
        assert.ok(!tools.definitions.some((entry) => entry.function.name === 'replace_in_file'), 'the platform name is hidden');
        assert.equal((await tools.call(edit, JSON.stringify(args))).ok, true, `${style} edit works`);
        assert.match(await readFile(path.join(root, 'src', 'a.ts'), 'utf8'), /a = 3/);
        // The confinement still applies under any name.
        assert.equal((await tools.call(edit, JSON.stringify({ ...args, [Object.keys(args)[0]]: '../escape.ts' }))).ok, false);
    }
    // The platform's own names keep working, and the native style changes nothing.
    const claude = styleTools(createTools({ env, root }), 'claude');
    assert.equal((await claude.call('read_file', JSON.stringify({ path: 'README.md' }))).ok, true);
    assert.equal((await claude.call('Read', JSON.stringify({ file_path: 'README.md' }))).ok, true);
    const plain = createTools({ env, root });
    assert.equal(styleTools(plain, 'native'), plain);
    assert.equal(styleTools(plain, 'nonsense'), plain);
});
