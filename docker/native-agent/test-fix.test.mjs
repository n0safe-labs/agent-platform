import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLoopDecision, failedChecks, renderRemainingChecks, renderTestFixPrompt } from './test-fix.mjs';

const outcome = {
    results: [
        { command: 'npm test', code: 0, output: 'all good' },
        { command: 'tsc --noEmit', code: 2, output: 'src/a.ts(1,1): error TS1005: expected ;' },
        { command: 'npm run lint', code: 0, timedOut: true, output: 'still running' },
    ],
};

test('failing and timed-out checks are the ones the loop repairs', () => {
    assert.deepEqual(failedChecks(outcome).map((result) => result.command), ['tsc --noEmit', 'npm run lint']);
    assert.deepEqual(failedChecks({ results: [{ command: 'npm test', code: 0 }] }), []);
});

test('the repair prompt carries the failing output and says it is the one repair turn', () => {
    const prompt = renderTestFixPrompt(outcome);
    assert.match(prompt, /one repair turn/i);
    assert.match(prompt, /`tsc --noEmit` → exit 2/);
    assert.match(prompt, /error TS1005/);
    assert.match(prompt, /`npm run lint` → timed out/);
    assert.doesNotMatch(prompt, /all good/);
    assert.equal(renderTestFixPrompt({ results: [] }), '');
});

test('remaining failures are reported with the command and no fake success', () => {
    const section = renderRemainingChecks(outcome);
    assert.match(section, /Remaining check failures after one repair turn/);
    assert.match(section, /`tsc --noEmit`: exit 2/);
    assert.match(section, /`npm run lint`: timed out/);
    assert.equal(renderRemainingChecks({ results: [{ code: 0, command: 'npm test' }] }), '');
});

test('the decision is repair once, then report, never a second repair', () => {
    assert.equal(checkLoopDecision({ failed: 0, repaired: false, ran: true }), 'none');
    assert.equal(checkLoopDecision({ failed: 2, repaired: false, ran: true }), 'repair');
    assert.equal(checkLoopDecision({ failed: 2, repaired: true, ran: true }), 'report');
    assert.equal(checkLoopDecision({ failed: 2, repaired: false, ran: false }), 'none');
});
