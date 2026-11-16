import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmationNote, previewCard, previewToolCall, readDryRunMode } from './dry-run.mjs';

test('readDryRunMode is off by default', () => {
    assert.equal(readDryRunMode({}), 'off');
    assert.equal(readDryRunMode({ AGENT_DRY_RUN: 'confirm' }), 'confirm');
    assert.equal(readDryRunMode({ AGENT_DRY_RUN: 'nope' }), 'off');
});

test('a write maps to its file and carries no target for reads', () => {
    assert.equal(previewToolCall('read_file', { path: 'a.ts' }), null);
    const preview = previewToolCall('write_file', { path: 'src/a.ts', content: 'secret body' });
    assert.equal(preview.kind, 'files');
    assert.deepEqual(preview.files, ['src/a.ts']);
    assert.equal(preview.commands.length, 0);
    assert.equal(preview.risk, 'low');
    assert.equal('content' in JSON.parse(JSON.stringify(preview)).args, true);
});

test('a move lists both files; a delete and CI paths are high risk', () => {
    assert.deepEqual(previewToolCall('move_file', { from: 'a.ts', to: 'b.ts' }).files, ['a.ts', 'b.ts']);
    assert.equal(previewToolCall('delete_file', { path: 'a.ts' }).risk, 'high');
    assert.equal(previewToolCall('write_file', { path: '.github/workflows/ci.yml' }).risk, 'high');
    assert.equal(previewToolCall('write_file', { path: '../etc/passwd' }).risk, 'high');
});

test('shell calls map to their command and destructive commands are high risk', () => {
    const run = previewToolCall('run_command', { command: 'npm test' });
    assert.deepEqual(run.commands, ['npm test']);
    assert.equal(run.risk, 'low');
    assert.equal(previewToolCall('run_command', { command: 'rm -rf /workspace' }).risk, 'high');
    assert.equal(previewToolCall('run_command', { command: 'npm install left-pad' }).risk, 'medium');
    assert.equal(previewToolCall('run_tests', {}).commands[0].includes('discovered test command'), true);
});

test('confirmation strips confirm from the arguments and the note says how to apply', () => {
    const preview = previewToolCall('write_file', { path: 'a.ts', content: 'x', confirm: true });
    assert.equal('confirm' in preview.args, false);
    assert.match(confirmationNote(preview, 'write_file'), /plus "confirm": true/);
    const card = previewCard(preview, { step: 3 });
    assert.equal(card.key, 'dry-run');
    assert.match(card.body, /```agent-dry-run/);
    assert.doesNotMatch(card.body, /secret body/);
});
