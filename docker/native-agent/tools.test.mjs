import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createTools, WRITE_TOOLS } from './tools.mjs';
import { STYLES, STYLE_NAMES, parseToolList, styleTools } from './tool-styles.mjs';
const STYLES_HAS = (style, tool) => Object.hasOwn(STYLES[style], tool);

// A login shell reads the user's own profile (which may change directory or print): the tests must not depend on it.
const env = { PATH: process.env.PATH, HOME: tmpdir() };


// Every temporary folder a test makes is removed when the file's tests finish (they used to pile up in the temp directory).
const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});

async function repo() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-tools-'));
    madeDirs.push(root);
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
    // Platform tools such as request_capability are not renamed by any style.
    for (const style of STYLE_NAMES) assert.equal(STYLES_HAS(style, 'request_capability'), false);
});

// ---- code intelligence -----------------------------------------------------------------------------------------------

import { outlineLanguage, outlineSource, validRev } from './tools.mjs';

async function history() {
    const root = await repo();
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');
    execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=Tester', 'commit', '-q', '-am', 'second change'], { cwd: root });
    return root;
}

test('git_log shows the history, for a path, with limit and since', async () => {
    const tools = createTools({ env, root: await history(), readOnly: true });
    const all = await tools.call('git_log', '{}');
    assert.equal(all.ok, true);
    assert.match(all.output, /second change/);
    assert.match(all.output, /files/);
    const limited = await tools.call('git_log', JSON.stringify({ limit: 1 }));
    assert.equal(limited.output.trim().split('\n').length, 1);
    assert.match((await tools.call('git_log', JSON.stringify({ path: 'src/a.ts' }))).output, /second change/);
    assert.doesNotMatch((await tools.call('git_log', JSON.stringify({ path: 'README.md' }))).output, /second change/);
    assert.equal((await tools.call('git_log', JSON.stringify({ since: '2 weeks ago' }))).ok, true);
    assert.match((await tools.call('git_log', JSON.stringify({ since: '1999-01-01' }))).output, /second change/);
    assert.equal((await tools.call('git_log', JSON.stringify({ limit: 31 }))).ok, false);
    assert.equal((await tools.call('git_log', JSON.stringify({ limit: 'x' }))).ok, false);
    assert.equal((await tools.call('git_log', JSON.stringify({ since: '--output=/tmp/x' }))).ok, false);
    assert.equal((await tools.call('git_log', JSON.stringify({ path: '../../etc' }))).ok, false);
    assert.equal((await tools.call('git_log', JSON.stringify({ path: '.git/config' }))).ok, false);
});

test('git_show gives stat and patch and refuses anything that could be an option', async () => {
    const tools = createTools({ env, root: await history(), readOnly: true });
    const shown = await tools.call('git_show', JSON.stringify({ rev: 'HEAD' }));
    assert.equal(shown.ok, true);
    assert.match(shown.output, /second change/);
    assert.match(shown.output, /src\/a\.ts \| 1 \+/);
    assert.match(shown.output, /\+export const b = 2;/);
    assert.match((await tools.call('git_show', JSON.stringify({ rev: 'HEAD~1', path: 'README.md' }))).output, /# hi/);
    for (const rev of ['--output=/tmp/pwned', '-p', '', 'HEAD; ls', 'HEAD:src/a.ts', 'a..b', 'HEAD$(id)', '--help']) {
        const refused = await tools.call('git_show', JSON.stringify({ rev }));
        assert.equal(refused.ok, false, rev);
    }
    assert.equal((await tools.call('git_show', JSON.stringify({ rev: 'nosuchrev' }))).ok, false);
    assert.equal(validRev('v1.2.3-rc+1'), true);
    assert.equal(validRev('feature/x@{1}'), false);
    assert.equal(validRev('origin/main~2^'), true);
    assert.equal(validRev(undefined), false);
});

test('git_blame blames a range and validates numbers and paths', async () => {
    const tools = createTools({ env, root: await history(), readOnly: true });
    const blamed = await tools.call('git_blame', JSON.stringify({ path: 'src/a.ts', start: 2, end: 2 }));
    assert.equal(blamed.ok, true);
    assert.match(blamed.output, /Tester/);
    assert.match(blamed.output, /export const b = 2;/);
    assert.equal(blamed.output.trim().split('\n').length, 1);
    assert.equal((await tools.call('git_blame', JSON.stringify({ path: 'src/a.ts' }))).output.trim().split('\n').length, 2);
    for (const args of [{ path: 'src/a.ts', start: 0 }, { path: 'src/a.ts', start: 3, end: 1 }, { path: 'src/a.ts', start: 1, end: 900 }, { path: 'src/a.ts', start: '1' }, { path: 'src' }, { path: 'nope.ts' }, { path: '/etc/passwd' }, { path: '-L1,2' }]) {
        assert.equal((await tools.call('git_blame', JSON.stringify(args))).ok, false, JSON.stringify(args));
    }
});

test('read_many_files reads several files, cuts each, and reports the ones it cannot read', async () => {
    const root = await repo();
    await writeFile(path.join(root, 'big.txt'), 'x'.repeat(10_000));
    await writeFile(path.join(root, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
    const tools = createTools({ env, root, readOnly: true });
    const out = await tools.call('read_many_files', JSON.stringify({ paths: ['README.md', 'src/a.ts', 'big.txt', 'bin.dat', 'missing.md', '../outside', '.git/config', 'src'], max_chars_each: 500 }));
    assert.equal(out.ok, true);
    assert.match(out.output, /=== README\.md ===\n# hi/);
    assert.match(out.output, /=== src\/a\.ts ===\nexport const a = 1;/);
    assert.match(out.output, /cut at 500 characters of 10000 bytes/);
    assert.match(out.output, /=== bin\.dat ===\n\[Binary file\]/);
    assert.match(out.output, /=== missing\.md ===\n\[No such file\]/);
    assert.match(out.output, /=== \.\.\/outside ===\n\[Path is outside the workspace\]/);
    assert.match(out.output, /=== \.git\/config ===\n\[The \.git directory is off limits\]/);
    assert.match(out.output, /=== src ===\n\[Not a file\]/);
    assert.equal((await tools.call('read_many_files', JSON.stringify({ paths: Array(13).fill('README.md') }))).ok, false);
    assert.equal((await tools.call('read_many_files', JSON.stringify({ paths: [] }))).ok, false);
    assert.equal((await tools.call('read_many_files', JSON.stringify({ paths: 'README.md' }))).ok, false);
    assert.equal((await tools.call('read_many_files', JSON.stringify({ paths: ['README.md'], max_chars_each: 5 }))).ok, false);
});

const SAMPLES = {
    ts: ['export class Store extends Base {\n  private items = [];\n  async load(id: string): Promise<void> {\n    if (id) {\n    }\n  }\n  static create() {\n  }\n}\nexport async function main() {}\nexport const handler = async (req, res) => {};\nconst helper = (a) => a;\nexport interface Opts { a: number }\nexport type Id = string;\nexport const LIMIT = 5;\nfunction* gen() {}\n', ['class Store', 'method load', 'method create', 'function main', 'function handler', 'function helper', 'type Opts', 'type Id', 'export LIMIT', 'function gen']],
    py: ['import os\n\nclass Repo(Base):\n    def get(self, id):\n        pass\n\nasync def fetch():\n    pass\n', ['class Repo', 'function get', 'function fetch']],
    go: ['package x\n\ntype Server struct {\n}\n\ntype Handler interface {\n}\n\nfunc (s *Server) Start() error {\n}\n\nfunc main() {\n}\n', ['type Server', 'type Handler', 'function Start', 'function main']],
    java: ['public class Foo {\n    private static final int X = 1;\n    public void run(String a) {\n    }\n    protected static <T> List<T> all() {\n    }\n}\ninterface Bar {}\n', ['class Foo', 'function run', 'function all', 'class Bar']],
    cs: ['namespace N {\n  public sealed class Svc {\n    public async Task<int> RunAsync(int a) {\n    }\n  }\n}\n', ['class Svc', 'function RunAsync']],
    rb: ['module Api\n  class User\n    def self.find(id)\n    end\n    def save!\n    end\n  end\nend\n', ['class Api', 'class User', 'function self.find', 'function save!']],
    rs: ['pub struct Cfg {\n}\nimpl Cfg {\n    pub async fn load() {}\n    fn helper(&self) {}\n}\npub(crate) trait Run {}\n', ['type Cfg', 'impl Cfg', 'function load', 'function helper', 'type Run']],
    php: ['<?php\nabstract class Ctl {\n  public static function index() {}\n  private function x() {}\n}\ninterface I {}\nfunction top() {}\n', ['class Ctl', 'function index', 'function x', 'class I', 'function top']],
};

test('outlineSource finds symbols with line numbers in each language', () => {
    for (const [ext, [source, expected]] of Object.entries(SAMPLES)) {
        const language = outlineLanguage(`file.${ext}`);
        assert.ok(language, ext);
        const found = outlineSource(source, language).map((symbol) => `${symbol.kind} ${symbol.name}`);
        assert.deepEqual(found, expected, ext);
    }
    assert.equal(outlineSource('class A {\n}\nfunction f() {}', 'js')[1].line, 3);
    assert.equal(outlineLanguage('x.md'), null);
    assert.equal(outlineLanguage('x.tsx'), 'js');
    assert.deepEqual(outlineSource('if (x) {\n}\nwhile (y) {\n}\n', 'js'), []);
});

test('outline tool reads a file inside the workspace only', async () => {
    const root = await repo();
    await writeFile(path.join(root, 'src', 'b.py'), 'class A:\n    def m(self):\n        pass\n');
    const tools = createTools({ env, root, readOnly: true });
    const out = await tools.call('outline', JSON.stringify({ path: 'src/b.py' }));
    assert.equal(out.ok, true);
    assert.match(out.output, /^src\/b\.py \(4 lines\)\n1: class A\n2: {5}function m/);
    assert.match((await tools.call('outline', JSON.stringify({ path: 'README.md' }))).output, /No outline for this file type/);
    assert.equal((await tools.call('outline', JSON.stringify({ path: '../x.py' }))).ok, false);
    assert.equal((await tools.call('outline', JSON.stringify({ path: 'src' }))).ok, false);
    assert.match((await tools.call('outline', JSON.stringify({ path: 'src/a.ts' }))).output, /export LIMIT|function|export a/);
});

test('the code intelligence tools are read-only tools: offered in read-only runs and to a narrowed toolbox', () => {
    const names = ['git_log', 'git_show', 'git_blame', 'read_many_files', 'outline'];
    const readOnly = createTools({ env, root: tmpdir(), readOnly: true });
    for (const name of names) assert.ok(readOnly.names.includes(name), name);
    assert.ok(!WRITE_TOOLS.some((name) => names.includes(name)));
    const narrowed = createTools({ env, root: tmpdir(), enabled: ['outline', 'read_file'] });
    assert.deepEqual([...narrowed.names].sort(), ['outline', 'read_file']);
    // Unknown names in a style stay as they are.
    assert.ok(styleTools(readOnly, 'claude').names.includes('git_blame'));
});

import { commandEnv as grantedCommandEnv } from './tools.mjs';
test('commands see an approved credential and nothing else secret', () => {
    const env = grantedCommandEnv({ PATH: '/bin', OPENAI_API_KEY: 'sk-x', NPM_TOKEN: 'abc', AGENT_GRANTED_SECRETS: 'NPM_TOKEN, AGENT_HOST_TOKEN, MISSING', AGENT_HOST_TOKEN: 'h' });
    assert.equal(env.NPM_TOKEN, 'abc');
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.AGENT_HOST_TOKEN, undefined);
});

test('run_command: exit code and [stderr] shape, timeout, output cap notice, scrubbed environment', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'native-runcmd-'));
    madeDirs.push(root);
    process.env.AGENT_MODEL_API_KEY_TEST = 'sk-leak-me-0123456789';
    process.env.AHP_TOKEN_TEST = 'ahp-leak-me-0123456789';
    try {
        const tools = createTools({ root }); // default env is commandEnv(process.env)
        const both = await tools.call('run_command', { command: 'printf out; printf err >&2' });
        assert.match(both.output, /^exit code 0\nout\n\[stderr\]\nerr$/);

        const envOut = await tools.call('run_command', { command: 'printf "model=[$AGENT_MODEL_API_KEY_TEST] ahp=[$AHP_TOKEN_TEST]"' });
        assert.match(envOut.output, /^exit code 0\nmodel=\[\] ahp=\[\]$/);
        assert.doesNotMatch(envOut.output, /sk-leak|ahp-leak/);

        const slow = await tools.call('run_command', { command: 'sleep 5', timeout_seconds: 1 });
        assert.match(slow.output, /^\[timed out after 1s\]\nexit code 1\n/);

        const big = await tools.call('run_command', { command: `node -e "process.stdout.write('x'.repeat(200000))"` });
        assert.match(big.output, /exit code 0/);
        assert.match(big.output, /truncated at 65536 bytes/);
        assert.ok(big.output.length < 21_000, `the visible output stays capped (${big.output.length})`);
    } finally {
        delete process.env.AGENT_MODEL_API_KEY_TEST;
        delete process.env.AHP_TOKEN_TEST;
    }
});
