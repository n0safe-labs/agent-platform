import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCheckpoint, checkpointReport, checkpointSummary, prepareResume, validateCheckpoint } from './checkpoints.mjs';

test('checkpoint report: a step, what changed and the conversation, never a secret', () => {
    const checkpoint = buildCheckpoint({
        step: 4,
        messages: [
            { role: 'system', content: 'you are an agent' },
            { role: 'user', content: 'fix the bug' },
            { role: 'assistant', content: 'Reading the payment module first.' },
            { role: 'tool', tool_call_id: 'call-1', content: 'secret-ish output' },
        ],
        changed: ['src/pay.ts', 'src/pay.ts', 'src/other.ts'],
        used: { prompt: 10, completion: 5, total: 15, requests: 2 },
    });
    const report = checkpointReport(checkpoint);
    assert.equal(report.version, 1);
    assert.equal(report.step, 4);
    assert.equal(report.summary, 'Reading the payment module first.');
    assert.deepEqual(report.changed, ['src/pay.ts', 'src/other.ts']);
    assert.equal(report.messages.length, 4);
    // The controller accepts what the report says: same shape it validates in the API.
    assert.equal(validateCheckpoint({ ...report, messages: checkpoint.messages }).valid, true);
});

test('checkpoint summary: falls back to the phase when the model has not spoken yet', () => {
    assert.equal(checkpointSummary({ step: 1, messages: [], phase: 'verifier' }), 'verifier');
    assert.equal(checkpointSummary({ step: 1, messages: [{ role: 'assistant', content: '  ' }] }), '');
});

test('prepareResume: a reported checkpoint resumes only when it is complete', () => {
    const checkpoint = buildCheckpoint({ step: 2, messages: [{ role: 'system', content: 's' }, { role: 'user', content: 't' }, { role: 'assistant', content: 'a' }] });
    const report = checkpointReport(checkpoint);
    assert.equal(prepareResume({ ...report, messages: checkpoint.messages })?.step, 2);
    // A report whose conversation was trimmed away is refused, not half-used.
    assert.equal(prepareResume({ ...report, messages: [] }), null);
});
