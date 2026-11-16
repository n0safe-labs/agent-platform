import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createSymbolIndex, readSymbolIndexConfig } from './symbol-index.mjs';

const dirs = [];
after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-index-'));
    dirs.push(root);
    await writeFile(path.join(root, 'a.ts'), 'export class Store {\n  load(id: string) {\n    return id;\n  }\n}\nexport function parseConfig() {}\n');
    return root;
}

const filesOf = (root, text, mtimeMs = 1) => [{ relative: 'a.ts', text, size: text.length, mtimeMs }];

test('symbols are parsed once per commit and reused while the stamp is unchanged', async () => {
    const root = await workspace();
    const text = await readFile(path.join(root, 'a.ts'), 'utf8');
    const index = await createSymbolIndex({ root, commit: 'abc123', persist: false });
    const first = await index.refresh(filesOf(root, text));
    assert.equal(first.files, 1);
    assert.equal(first.changed, 1);
    assert.equal(first.reused, 0);
    const second = await index.refresh(filesOf(root, text));
    assert.equal(second.changed, 0);
    assert.equal(second.reused, 1);
    assert.ok(first.symbols >= 3);
});

test('a changed file is re-parsed, the cache key is the commit and the JSON is bounded', async () => {
    const root = await workspace();
    const text = await readFile(path.join(root, 'a.ts'), 'utf8');
    const index = await createSymbolIndex({ root, commit: 'abc123', persist: true, now: () => 5 });
    await index.refresh(filesOf(root, text, 1));
    const changed = await index.refresh(filesOf(root, `${text}\nexport const later = 1;\n`, 2));
    assert.equal(changed.changed, 1);
    const stored = JSON.parse(await readFile(path.join(root, '.agent-artifacts/symbol-index/abc123.json'), 'utf8'));
    assert.equal(stored.commit, 'abc123');
    assert.ok(stored.entries['a.ts'].symbols.some((symbol) => symbol.name === 'later'));

    // A different commit does not read the other commit's cache.
    const other = await createSymbolIndex({ root, commit: 'def456', persist: true });
    assert.equal(other.stats().files, 0);
});

test('find returns definitions by name or dotted last segment, bounded and by prefix', async () => {
    const root = await workspace();
    const text = await readFile(path.join(root, 'a.ts'), 'utf8');
    const index = await createSymbolIndex({ root, commit: '', persist: false });
    await index.refresh(filesOf(root, text));
    const hits = await index.find('Store.load');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].path, 'a.ts');
    assert.equal(hits[0].name, 'load');
    assert.equal(hits[0].line, 2);
    assert.deepEqual(await index.find('parseConfig', { prefix: 'nope' }), []);
    assert.equal((await index.find('parseConfig', { limit: 1 })).length, 1);
    assert.deepEqual((await index.symbolsOf('a.ts', text, { size: text.length, mtimeMs: 1 })).map((symbol) => symbol.name), ['Store', 'load', 'parseConfig']);
});

test('the index is off on request and its directory can move', () => {
    assert.equal(readSymbolIndexConfig({ AGENT_SYMBOL_INDEX: '0' }).enabled, false);
    assert.equal(readSymbolIndexConfig({ AGENT_SYMBOL_INDEX_DIR: 'tmp/idx' }).dir, 'tmp/idx');
    assert.equal(readSymbolIndexConfig({}).dir, '.agent-artifacts/symbol-index');
});
