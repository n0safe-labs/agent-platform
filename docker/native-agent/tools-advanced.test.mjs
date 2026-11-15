import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createTools } from './tools.mjs';
import { createSessionRegistry } from './browser-sessions.mjs';
import { changedPathsFromStatus, createCache, definitionsInText, importSpecifierMap, isTestPath, moduleSpecifiersFor, referenceEvidence, referencesInText, selectTests, testStem } from './repo-intel.mjs';

const env = { PATH: process.env.PATH, HOME: tmpdir() };
const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});

const call = (tools, name, args) => tools.call(name, JSON.stringify(args ?? {}));

/** A plain folder, deliberately WITHOUT git: the new tools must work there too. */
async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-advanced-'));
    madeDirs.push(root);
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'lib'), { recursive: true });
    await mkdir(path.join(root, 'tests'), { recursive: true });
    await mkdir(path.join(root, 'web'), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }));
    await writeFile(path.join(root, 'README.md'), '# demo\n');
    await writeFile(
        path.join(root, 'src', 'a.ts'),
        "export function parseConfig(value: string): string {\n    return value.trim();\n}\n\nexport class Store {\n    load(id: string) {\n        return id;\n    }\n}\n",
    );
    await writeFile(path.join(root, 'src', 'b.ts'), "import { parseConfig } from './a';\n\nexport const b = parseConfig(' x ');\n");
    await writeFile(path.join(root, 'src', 'a.test.ts'), "import { parseConfig } from './a';\nimport assert from 'node:assert/strict';\n\nassert.equal(parseConfig(' x '), 'x');\n");
    await writeFile(path.join(root, 'lib', 'util.js'), "const { parseConfig } = require('../src/a');\nmodule.exports = { parseConfig };\n");
    await writeFile(path.join(root, 'tests', 'util.test.js'), "const util = require('../lib/util');\n");
    await writeFile(path.join(root, 'web', 'style.css'), 'body { color: red; }\n');
    return root;
}

// ---- pure helpers -------------------------------------------------------------------------------------------------

test('createCache throttles by stamp and evicts the least recently used entry', () => {
    const cache = createCache({ limit: 2 });
    cache.set('a', 'A', 'm1:1');
    assert.equal(cache.get('a', 'm1:1'), 'A');
    assert.equal(cache.get('a', 'm1:2'), undefined, 'a changed mtime is a miss');
    assert.equal(cache.get('a', 'm1:1'), undefined, 'a miss removes the stale entry');
    cache.set('a', 'A', 's');
    cache.set('b', 'B', 's');
    cache.get('a', 's');
    cache.set('c', 'C', 's');
    assert.equal(cache.size, 2);
    assert.equal(cache.get('b', 's'), undefined, 'b was least recently used');
    assert.equal(cache.get('a', 's'), 'A');
    assert.equal(cache.get('c', 's'), 'C');
});

test('moduleSpecifiersFor knows relative, extensionless, index, package and python spellings', () => {
    const fromB = moduleSpecifiersFor('src/a.ts', 'src/b.ts');
    for (const wanted of ['./a', './a.ts', './a.js', 'a', 'src/a.ts']) assert.ok(fromB.includes(wanted), wanted);
    assert.ok(moduleSpecifiersFor('src/a.ts', 'tests/deep/x.test.ts').includes('../../src/a'));
    assert.ok(moduleSpecifiersFor('src/foo/index.ts', 'src/bar.ts').includes('./foo'));
    assert.ok(moduleSpecifiersFor('src/a.ts', 'src/b.ts', { packageName: 'demo' }).includes('demo/src/a'));
    assert.ok(moduleSpecifiersFor('pkg/mod.py', 'pkg/other.py').includes('.mod') || moduleSpecifiersFor('pkg/mod.py', 'pkg/other.py').includes('pkg.mod'));
    assert.deepEqual(moduleSpecifiersFor('', 'x.ts'), []);
});

test('import evidence follows require/import/from and names itself', () => {
    const text = "const x = 1;\nimport { a } from './a';\n";
    assert.deepEqual(importSpecifierMap(text).get('./a'), { line: 2, text: "import { a } from './a';" });
    assert.equal(referenceEvidence(text, ['./a']).line, 2);
    assert.equal(referenceEvidence("from pkg.mod import thing\n", ['pkg.mod']).line, 1);
    assert.equal(referenceEvidence('const name = "./a";\n', ['./a']), null, 'a plain string is not import evidence');
});

test('isTestPath and testStem cover the usual layouts', () => {
    for (const file of ['src/a.test.ts', 'src/a.spec.js', 'tests/a.ts', '__tests__/a.tsx', 'pkg/test_mod.py', 'pkg/mod_test.go', 'MavenTest.java', 'spec/user_spec.rb']) {
        assert.equal(isTestPath(file), true, file);
    }
    assert.equal(isTestPath('src/latest.ts'), false);
    assert.equal(testStem('src/a.test.ts'), 'a');
    assert.equal(testStem('pkg/test_mod.py'), 'mod');
    assert.equal(testStem('src/StoreTests.cs'), 'Store');
    assert.equal(testStem('src/index.test.ts'), 'src');
});

test('selectTests ranks by module name and import evidence, and only returns test files', () => {
    const changed = ['src/a.ts'];
    const ranked = selectTests(changed, [
        { path: 'src/a.test.ts', text: "import { a } from './a';" },
        { path: 'tests/other.test.ts', text: 'nothing here' },
        'src/a.ts',
    ]);
    assert.equal(ranked.length, 1);
    assert.equal(ranked[0].path, 'src/a.test.ts');
    assert.ok(ranked[0].score >= 18);
    assert.ok(ranked[0].reasons.some((reason) => /same module name/.test(reason)));
    assert.ok(ranked[0].reasons.some((reason) => /imports src\/a\.ts/.test(reason)));
    assert.deepEqual(selectTests([], ['src/a.test.ts']), []);
});

test('definitionsInText and referencesInText are bounded and whole-word', () => {
    const source = 'export function parseConfig(x) {\n}\nconst parseConfigs = 0;\nparseConfig(1);\n';
    assert.deepEqual(definitionsInText(source, 'parseConfig').map((hit) => hit.line), [1]);
    assert.deepEqual(referencesInText(source, 'parseConfig').map((hit) => hit.line), [1, 4]);
    assert.deepEqual(referencesInText(source, 'parseConfig', { perFile: 1 }).length, 1);
});

test('changedPathsFromStatus handles status codes, renames and the platform folders', () => {
    const paths = changedPathsFromStatus(' M src/a.ts\n?? new.ts\nR  old.ts -> src/b.ts\n?? .scope/x\n?? .agent-artifacts/y\n');
    assert.deepEqual(paths, ['src/a.ts', 'new.ts', 'src/b.ts']);
});

test('the in-memory session registry records notes and screenshots and never keeps more than the cap', () => {
    let tick = 0;
    const registry = createSessionRegistry({ now: () => `t${++tick}` });
    assert.match(registry.format(), /No browser sessions/);
    const session = registry.start('login flow');
    assert.equal(session.name, 'login flow');
    assert.equal(registry.current, 'login flow');
    registry.note('opened the login page');
    registry.screenshot('/workspace/.agent-artifacts/login.png');
    assert.equal(registry.list()[0].notes.length, 1);
    assert.equal(registry.list()[0].screenshots.length, 1);
    const other = registry.start('checkout');
    assert.equal(registry.current, 'checkout');
    assert.equal(registry.use('login flow').name, 'login flow');
    assert.match(registry.format(), /current: login flow/);
    assert.equal(registry.end('checkout').name, 'checkout');
    assert.equal(registry.size, 1);
    assert.throws(() => registry.start('../evil'), /session name/);
    assert.throws(() => registry.use('missing'), /no session/);
    assert.throws(() => registry.note('  '), /required/);
});

// ---- tools against a temp folder without git ---------------------------------------------------------------

test('repo_map gives the tree, language counts and manifests, bounded by depth', async () => {
    const root = await workspace();
    const tools = createTools({ root, env, readOnly: true });
    const map = await call(tools, 'repo_map', { depth: 2 });
    assert.equal(map.ok, true);
    assert.match(map.output, /repository map of \./);
    assert.match(map.output, /TypeScript 3/);
    assert.match(map.output, /JavaScript 2/);
    assert.match(map.output, /key manifests: .*package\.json/);
    assert.match(map.output, /src\//);
    assert.match(map.output, /a\.ts/);
    assert.ok(map.output.length < 20_000);
    assert.equal((await call(tools, 'repo_map', { depth: 99 })).ok, false);
    assert.equal((await call(tools, 'repo_map', { max_entries: 1 })).ok, false);
});

test('find_symbol finds definitions and find_references finds uses, inside the workspace', async () => {
    const root = await workspace();
    const tools = createTools({ root, env, readOnly: true });
    const symbol = await call(tools, 'find_symbol', { name: 'parseConfig' });
    assert.equal(symbol.ok, true);
    assert.match(symbol.output, /src\/a\.ts:1: export function parseConfig/);
    assert.doesNotMatch(symbol.output, /src\/b\.ts/, 'uses are not definitions');
    const method = await call(tools, 'find_symbol', { name: 'Store.load' });
    assert.match(method.output, /src\/a\.ts:6: load\(id: string\) \{/);
    assert.match((await call(tools, 'find_symbol', { name: 'nothingHere' })).output, /No likely definition/);
    assert.equal((await call(tools, 'find_symbol', { name: '--bad' })).ok, false);
    assert.equal((await call(tools, 'find_symbol', { name: 'x', path: '../etc' })).ok, false);

    const refs = await call(tools, 'find_references', { name: 'parseConfig' });
    assert.equal(refs.ok, true);
    for (const file of ['src/a.ts', 'src/b.ts', 'src/a.test.ts', 'lib/util.js']) assert.match(refs.output, new RegExp(file.replace('.', '\\.')));
    assert.match(refs.output, /src\/b\.ts:1: import \{ parseConfig \} from '\.\/a';/);
    assert.match((await call(tools, 'find_references', { name: 'parseConfigs' })).output, /No references/);
});

test('impact_analysis finds reverse imports and the tests touching a changed file', async () => {
    const root = await workspace();
    const tools = createTools({ root, env, readOnly: true });
    const impact = await call(tools, 'impact_analysis', { path: 'src/a.ts' });
    assert.equal(impact.ok, true);
    assert.match(impact.output, /textual reverse imports/);
    assert.match(impact.output, /src\/b\.ts:1: import \{ parseConfig \} from '\.\/a';/);
    assert.match(impact.output, /lib\/util\.js:1:.*\.\.\/src\/a/);
    assert.match(impact.output, /tests touching it/);
    assert.match(impact.output, /src\/a\.test\.ts/);
    assert.match((await call(tools, 'impact_analysis', { path: 'web' })).output, /impact analysis for web/);
    assert.equal((await call(tools, 'impact_analysis', { path: '../x' })).ok, false);
    assert.equal((await call(tools, 'impact_analysis', { path: 'missing.ts' })).ok, false);
});

test('select_tests picks tests by name and import, and changed_tests says git is missing', async () => {
    const root = await workspace();
    const tools = createTools({ root, env, readOnly: true });
    const picked = await call(tools, 'select_tests', { paths: ['src/a.ts'] });
    assert.equal(picked.ok, true);
    assert.match(picked.output, /src\/a\.test\.ts \(score \d+: .*same module name/);
    assert.match(picked.output, /imports src\/a\.ts/);
    assert.match((await call(tools, 'select_tests', { paths: ['web/style.css'] })).output, /No existing test files matched/);
    assert.equal((await call(tools, 'select_tests', { paths: [] })).ok, false);
    assert.equal((await call(tools, 'select_tests', { paths: ['../etc/passwd'] })).ok, false);
    assert.equal((await call(tools, 'select_tests', { paths: 'src/a.ts' })).ok, false);

    const changed = await call(tools, 'changed_tests');
    assert.equal(changed.ok, true);
    assert.match(changed.output, /Not a git repository/);
});

test('read_file and search reuse the in-run cache and invalidate on mtime/size', async () => {
    const root = await workspace();
    const tools = createTools({ root, env, readOnly: true });
    assert.match((await call(tools, 'read_file', { path: 'src/a.ts' })).output, /parseConfig/);
    await writeFile(path.join(root, 'src', 'a.ts'), 'export const changed = 1;\n');
    const future = new Date(Date.now() + 2000);
    await utimes(path.join(root, 'src', 'a.ts'), future, future);
    assert.match((await call(tools, 'read_file', { path: 'src/a.ts' })).output, /changed = 1/, 'a new mtime is a new read');

    const before = await call(tools, 'search', { pattern: 'changed' });
    assert.equal(before.ok, true);
    await writeFile(path.join(root, 'src', 'c.ts'), 'export const changedAgain = 1;\n');
    await utimes(path.join(root, 'src', 'c.ts'), future, future);
    // The directory stamp is what search keys on: touch it so the new file is visible.
    await utimes(root, future, future);
    assert.match((await call(tools, 'search', { pattern: 'changedAgain' })).output, /src\/c\.ts/, 'the directory stamp invalidated the search cache');
    assert.match((await call(tools, 'search', { pattern: 'changedAgain', fresh: true })).output, /src\/c\.ts/);
});

test('the new repository tools are read-only, offered by default and can be narrowed', async () => {
    const root = await workspace();
    const names = ['repo_map', 'find_symbol', 'find_references', 'impact_analysis', 'select_tests', 'changed_tests'];
    const readOnly = createTools({ root, env, readOnly: true });
    for (const name of names) assert.ok(readOnly.names.includes(name), name);
    assert.deepEqual(createTools({ root, env, enabled: ['find_symbol'] }).names, ['find_symbol']);
    const full = createTools({ root, env });
    for (const name of names) assert.ok(full.definitions.some((definition) => definition.function.name === name), name);
    for (const definition of full.definitions.filter((entry) => names.includes(entry.function.name))) {
        assert.ok(definition.function.description.length > 60, `${definition.function.name} has a precise description`);
    }
});

test('read_skill still works next to the new tools', async () => {
    const root = await workspace();
    await mkdir(path.join(root, '.agents', 'skills', 'deploy'), { recursive: true });
    await writeFile(path.join(root, '.agents', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Ship it\n---\n\nRun the checks.\n');
    const tools = createTools({ root, env, readOnly: true });
    assert.match((await call(tools, 'read_skill', { name: 'deploy' })).output, /Run the checks/);
});

test('the browser session tool is registered when browser tools are offered', async () => {
    const { createBrowserTools } = await import('./browser-tool.mjs');
    // No engine is loaded: the registry actions never touch the page.
    const browser = createBrowserTools({ environments: [], chromium: { launch: async () => { throw new Error('no browser'); } } });
    assert.ok(browser.names.includes('browser_session'));
    assert.match((await browser.call('browser_session', '{}')).output, /No browser sessions/);
    const started = await browser.call('browser_session', JSON.stringify({ action: 'start', name: 'checkout' }));
    assert.equal(started.ok, true);
    assert.match((await browser.call('browser_session', JSON.stringify({ action: 'note', text: 'cart page is blank' }))).output, /Note recorded/);
    assert.match((await browser.call('browser_session', '{}')).output, /cart page is blank/);
    assert.equal((await browser.call('browser_session', JSON.stringify({ action: 'wat' }))).ok, false);
});
