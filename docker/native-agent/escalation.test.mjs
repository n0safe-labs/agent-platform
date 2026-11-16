import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_QUESTION_CHARS, NEEDS_HELP_EVENT, NEEDS_HELP_KEY, helpCard, helpPayload, helpResult, parseHelp, readHelpLimit } from './escalation.mjs';

test('parseHelp keeps one concise question and optional context and assumption', () => {
    const { help } = parseHelp({ question: '  Should the migration run before the deploy? ', context: 'Both orders pass locally.', assume: 'Run it before.' });
    assert.deepEqual(help, { question: 'Should the migration run before the deploy?', context: 'Both orders pass locally.', assume: 'Run it before.' });
    assert.deepEqual(parseHelp({ question: '' }), { error: 'give the one question you need answered' });
    assert.match(parseHelp({ question: 'x'.repeat(MAX_QUESTION_CHARS + 1) }).error, /under 300 characters/);
    assert.deepEqual(parseHelp({ question: 'Which branch?' }), { help: { question: 'Which branch?' } });
});

test('the card, the payload and the turn-ending result agree on the question', () => {
    const help = { question: 'Which environment?', context: 'Staging is not reachable.', assume: 'Test locally.' };
    const card = helpCard(help, { step: 4 });
    assert.equal(card.key, NEEDS_HELP_KEY);
    assert.equal(card.tone, 'warning');
    assert.match(card.body, /\*\*Which environment\?\*\*/);
    assert.match(card.body, /would assume: Test locally\./);
    assert.deepEqual(card.facts, [{ label: 'Paused at step', value: '4' }]);

    const payload = helpPayload(help, { step: 4 });
    assert.equal(payload.type, NEEDS_HELP_EVENT);
    assert.equal(payload.kind, 'needs_help');
    assert.equal(payload.question, 'Which environment?');

    const result = helpResult(help, { step: 4 });
    assert.equal(result.summary, '');
    assert.deepEqual(result.questions, ['Which environment?']);
    assert.equal(result.needsHelp.question, 'Which environment?');
});

test('readHelpLimit defaults to one escalation per run and stays bounded', () => {
    assert.equal(readHelpLimit({}), 1);
    assert.equal(readHelpLimit({ AGENT_HELP_LIMIT: '0' }), 0);
    assert.equal(readHelpLimit({ AGENT_HELP_LIMIT: '9' }), 3);
});
