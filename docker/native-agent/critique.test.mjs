import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCritiquePrompt, critiqueCard, critiqueRepair, parseCritique, readCritiqueMode, shouldCritique } from './critique.mjs';

test('readCritiqueMode is off by default and accepts only the three modes', () => {
    assert.equal(readCritiqueMode({}), 'off');
    assert.equal(readCritiqueMode({ AGENT_SELF_CRITIQUE: 'auto' }), 'auto');
    assert.equal(readCritiqueMode({ AGENT_SELF_CRITIQUE: 'ALWAYS' }), 'always');
    assert.equal(readCritiqueMode({ AGENT_SELF_CRITIQUE: 'yes' }), 'off');
});

test('shouldCritique triggers once, before the final answer, and only auto needs a change', () => {
    assert.equal(shouldCritique('off', { changedCount: 1 }), false);
    assert.equal(shouldCritique('auto', { changedCount: 0, hasDiff: false }), false);
    assert.equal(shouldCritique('auto', { changedCount: 1 }), true);
    assert.equal(shouldCritique('auto', { hasDiff: true }), true);
    assert.equal(shouldCritique('always', { changedCount: 0 }), true);
    assert.equal(shouldCritique('auto', { changedCount: 1, alreadyCritiqued: true }), false);
    assert.equal(shouldCritique('always', { lastStep: true }), false);
});

test('parseCritique reads a JSON object out of prose and only major/critical block', () => {
    const result = parseCritique('Here is my verdict:\n```json\n{"verdict":"issues","summary":"Missing the edge case","issues":[{"severity":"major","title":"Null path","file":"src/a.ts"},{"severity":"minor","title":"Naming"}]}\n```');
    assert.equal(result.verdict, 'issues');
    assert.equal(result.issues.length, 2);
    assert.equal(result.blocking, 1);
    assert.match(critiqueRepair(result), /MAJOR Null path \(src\/a\.ts\)/);
    assert.doesNotMatch(critiqueRepair(result), /Naming/);
});

test('parseCritique handles a pass and unreadable text', () => {
    assert.deepEqual(parseCritique('{"verdict":"pass","issues":[]}'), { verdict: 'pass', summary: '', issues: [], blocking: 0 });
    assert.equal(parseCritique('no json here'), null);
});

test('buildCritiquePrompt includes the task, the answer, changed files and the diff, bounded', () => {
    const prompt = buildCritiquePrompt({ task: 'Fix login', diff: '+fixed', summary: 'Done', changed: ['src/a.ts'] });
    assert.match(prompt, /## Task\nFix login/);
    assert.match(prompt, /- src\/a\.ts/);
    assert.match(prompt, /\+fixed/);
});

test('critiqueCard records the evidence and the agent-critique fence', () => {
    const card = critiqueCard({ verdict: 'issues', summary: 's', issues: [{ severity: 'major', title: 't' }], blocking: 1 }, { mode: 'auto', diffChars: 12, changed: 1 });
    assert.equal(card.key, 'self-critique');
    assert.equal(card.tone, 'warning');
    assert.match(card.body, /```agent-critique/);
    assert.equal(critiqueCard(null).tone, 'warning');
});
