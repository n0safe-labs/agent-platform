import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin, { isMarkdown, resolveInside, titleOf, toDocument } from './index.mjs';

const ctx = { logger: { debug() {}, info() {}, warn() {}, error() {} } };

test('resolveInside accepts paths inside and refuses escapes', () => {
    assert.equal(resolveInside('/srv/docs', 'a/b.md'), '/srv/docs/a/b.md');
    for (const bad of ['../x.md', 'a/../../x.md', '/etc/passwd', '', '..', 'a\0b.md', 'C:\\x.md', '.']) assert.equal(resolveInside('/srv/docs', bad), null, bad);
});

test('isMarkdown and titleOf', () => {
    assert.ok(isMarkdown('A.MD'));
    assert.ok(!isMarkdown('a.txt') && !isMarkdown('.hidden.md'));
    assert.equal(titleOf('intro\n# Deploy runbook #\n', 'ops/x.md'), 'Deploy runbook');
    assert.equal(titleOf('no heading', 'ops/restart.md'), 'restart');
    assert.deepEqual(toDocument('ops/x.md', '# T', '2026-01-01T00:00:00.000Z').tags, ['ops']);
});

test('sync indexes markdown, skips big files, hidden and symlinks; read refuses escapes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mdf-'));
    const outside = await mkdtemp(join(tmpdir(), 'mdf-out-'));
    await mkdir(join(dir, 'ops'));
    await writeFile(join(dir, 'a.md'), '# Alpha\nbody');
    await writeFile(join(dir, 'ops', 'b.md'), 'beta');
    await writeFile(join(dir, 'note.txt'), 'ignored');
    await writeFile(join(dir, '.secret.md'), 'hidden');
    await writeFile(join(dir, 'big.md'), 'x'.repeat(1024 * 1024 + 1));
    await writeFile(join(outside, 'leak.md'), 'leak');
    await symlink(join(outside, 'leak.md'), join(dir, 'link.md'));
    const source = { folder: dir };
    const docs = [];
    for await (const doc of plugin.sync(ctx, source, {})) docs.push(doc);
    assert.deepEqual(docs.map((d) => d.uri), ['a.md', 'ops/b.md']);
    assert.equal(docs[0].title, 'Alpha');
    assert.equal((await plugin.read(ctx, source, 'ops/b.md')).body, 'beta');
    assert.equal(await plugin.read(ctx, source, '../' + outside.split('/').pop() + '/leak.md'), null);
    assert.equal(await plugin.read(ctx, source, 'link.md'), null);
    assert.equal(await plugin.read(ctx, source, 'big.md'), null);
    assert.equal(await plugin.read(ctx, source, 'note.txt'), null);
    assert.equal((await plugin.check(ctx, source)).ready, true);
    assert.equal((await plugin.check(ctx, { folder: 'relative' })).ready, false);
});
