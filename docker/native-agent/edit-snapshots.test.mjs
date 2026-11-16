import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { EditSnapshots, readSnapshotConfig, restoreAck, snapshotStoreFor } from './edit-snapshots.mjs';

const dirs = [];
after(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }); });

async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-snapshots-'));
    dirs.push(root);
    return root;
}

test('captures the previous content once per file, including files that did not exist', async () => {
    const root = await workspace();
    const snapshots = new EditSnapshots({ root });
    await writeFile(path.join(root, 'a.txt'), 'before');
    const first = await snapshots.capture(path.join(root, 'a.txt'), 'a.txt');
    assert.deepEqual({ stored: first.stored, existed: first.existed }, { stored: true, existed: true });
    await writeFile(path.join(root, 'a.txt'), 'after');
    assert.equal((await snapshots.capture(path.join(root, 'a.txt'), 'a.txt')).reason, 'already');
    const created = await snapshots.capture(path.join(root, 'new.txt'), 'new.txt');
    assert.equal(created.stored, true);
    assert.equal(created.existed, false);
    assert.deepEqual(snapshots.entries().map((entry) => [entry.path, entry.existed]), [['a.txt', true], ['new.txt', false]]);
});

test('restore all or some files, deleting a file that did not exist before', async () => {
    const root = await workspace();
    const snapshots = new EditSnapshots({ root });
    await writeFile(path.join(root, 'a.txt'), 'first');
    await writeFile(path.join(root, 'b.txt'), 'second');
    await snapshots.capture(path.join(root, 'a.txt'), 'a.txt');
    await snapshots.capture(path.join(root, 'b.txt'), 'b.txt');
    await snapshots.capture(path.join(root, 'new.txt'), 'new.txt');
    await writeFile(path.join(root, 'a.txt'), 'changed');
    await writeFile(path.join(root, 'b.txt'), 'changed');
    await writeFile(path.join(root, 'new.txt'), 'created');

    const partial = await snapshots.restore(['b.txt']);
    assert.deepEqual(partial.restored, ['b.txt']);
    assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'changed');
    assert.equal(await readFile(path.join(root, 'b.txt'), 'utf8'), 'second');

    const all = await snapshots.restore();
    assert.deepEqual(all.restored.sort(), ['a.txt', 'b.txt', 'new.txt']);
    assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'first');
    await assert.rejects(readFile(path.join(root, 'new.txt'), 'utf8'), /ENOENT/);
    assert.match(restoreAck(all), /Restored 3 files/);
});

test('the store is bounded in count, per-file size and total bytes', async () => {
    const root = await workspace();
    const snapshots = new EditSnapshots({ root, maxFiles: 1, maxFileBytes: 8, maxTotalBytes: 16 });
    await writeFile(path.join(root, 'big.txt'), 'x'.repeat(20));
    assert.equal((await snapshots.capture(path.join(root, 'big.txt'), 'big.txt')).reason, 'bytes');
    await writeFile(path.join(root, 'one.txt'), 'small');
    assert.equal((await snapshots.capture(path.join(root, 'one.txt'), 'one.txt')).stored, true);
    await writeFile(path.join(root, 'two.txt'), 'small');
    assert.equal((await snapshots.capture(path.join(root, 'two.txt'), 'two.txt')).reason, 'files');
    assert.equal(snapshots.snapshot().skipped.length, 2);
    assert.match(snapshots.card().body, /not backed up/);
});

test('a path that escapes the workspace is refused by restore', async () => {
    const root = await workspace();
    const snapshots = new EditSnapshots({ root });
    await mkdir(path.join(root, 'nested'), { recursive: true });
    const escape = path.relative(root, path.join(root, '..', 'outside.txt')) || '../outside.txt';
    snapshots.files.set(escape, { relative: escape, content: 'x', bytes: 1, existed: true, at: 0 });
    const outcome = await snapshots.restore([escape]);
    assert.deepEqual(outcome.failed, [escape]);
    assert.deepEqual(outcome.restored, []);
});

test('the registry shares one store per root and honours the off switch', async () => {
    const root = await workspace();
    const store = snapshotStoreFor(root, { env: {} });
    assert.equal(snapshotStoreFor(root, { env: {} }), store);
    assert.equal(snapshotStoreFor(root, { env: { AGENT_EDIT_SNAPSHOTS: '0' } }), null);
    assert.equal(readSnapshotConfig({ AGENT_EDIT_SNAPSHOTS: '0' }).enabled, false);
});
