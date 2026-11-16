import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommandOutputHistory, compareOutputs, diffNote, normalizeOutputLines } from './output-history.mjs';

test('the first output has nothing to compare; the second reports added, removed and new error lines', () => {
    const first = compareOutputs(undefined, 'ok\nstarted');
    assert.equal(first.first, true);
    assert.equal(first.changed, false);
    const diff = compareOutputs('ok\nstarted\nERROR: boom', 'ok\nstarted\n1 passed\nError: timeout');
    assert.equal(diff.changed, true);
    assert.deepEqual(diff.removed, ['ERROR: boom']);
    assert.deepEqual(diff.added, ['1 passed', 'Error: timeout']);
    assert.deepEqual(diff.errors, ['Error: timeout']);
    assert.match(diff.summary, /\+2 lines, -1 line, 1 new error line/);
    assert.deepEqual(compareOutputs('same\noutput', 'same\noutput'), { changed: false, first: false, added: [], removed: [], errors: [], summary: 'identical to the previous run' });
});

test('the diff note names the command and the new error, and the history keeps one baseline per command', () => {
    const history = new CommandOutputHistory();
    assert.equal(history.compare('npm test', 'pass').first, true);
    const second = history.compare('npm  test', 'pass\nFAIL: suite b');
    assert.equal(second.changed, true);
    assert.match(diffNote(second, { command: 'npm test' }), /previous `npm test`/);
    assert.match(diffNote(second, { command: 'npm test' }), /new error: FAIL: suite b/);
    assert.equal(history.any(), true);
    const snapshot = history.snapshot();
    assert.deepEqual(snapshot.commands, [{ command: 'npm test', runs: 2 }]);
    const card = history.card();
    assert.equal(card.key, 'command-output-diff');
    assert.equal(card.table.rows.length, 1);
});

test('line counts are multi-set aware and empty output is harmless', () => {
    assert.deepEqual(compareOutputs('a\na', 'a').removed, ['a']);
    assert.deepEqual(compareOutputs('a', 'a\na').added, ['a']);
    assert.deepEqual(normalizeOutputLines('a  \n\n  b\r\n'), ['a', '  b']);
    assert.equal(compareOutputs('', '').changed, false);
    assert.equal(new CommandOutputHistory().card(), null);
});
