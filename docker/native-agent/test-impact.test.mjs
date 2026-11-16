import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planTestImpact, renderTargetedChecks, selectChecks } from './test-checks.mjs';

const commands = [
    { command: 'npm test', kind: 'test', where: '.' },
    { command: 'cd apps/web && npm test', kind: 'test', where: 'apps/web' },
    { command: 'cd apps/api && npm run type-check', kind: 'typecheck', where: 'apps/api' },
    { command: 'cd apps/web && npm run lint', kind: 'lint', where: 'apps/web' },
    { command: 'cd apps/api && npm run test:e2e', kind: 'test', where: 'ci:e2e' },
    { command: 'npm install --ignore-scripts', kind: 'test', where: '.' },
    { command: 'npm run build', kind: 'build', where: '.' },
];

test('changed files map to the nearest package and tests win over lint and typecheck', () => {
    const plan = planTestImpact(commands, ['apps/web/src/a.ts', 'apps/web/src/b.ts']);
    assert.equal(plan.checks[0].command, 'cd apps/web && npm test');
    assert.equal(plan.checks[0].confidence, 'high');
    assert.deepEqual(plan.checks[0].reasons.slice(0, 2), ['covers a changed directory (apps/web)', 'nearest package']);
    assert.ok(plan.checks.some((check) => check.command === 'cd apps/web && npm run lint'));
});

test('at most three checks run and the rest are reported as skipped', () => {
    const plan = planTestImpact(commands, ['apps/web/src/a.ts', 'apps/api/src/b.ts']);
    assert.ok(plan.checks.length <= 3);
    assert.ok(plan.skipped.some((entry) => /cap/.test(entry.reason)));
    assert.ok(plan.skipped.some((entry) => entry.reason === 'CI-only guess'));
    assert.ok(plan.skipped.some((entry) => entry.reason === 'installs dependencies'));
    assert.ok(plan.skipped.some((entry) => entry.reason === 'not a test/typecheck/lint command'));
});

test('an empty change list still yields bounded, lower-confidence checks', () => {
    const plan = planTestImpact(commands, [], { max: 4 });
    assert.ok(plan.checks.length <= 4);
    assert.ok(plan.checks.every((check) => ['low', 'medium'].includes(check.confidence)));
    assert.deepEqual(selectChecks(commands, [], { max: 2 }).map((check) => check.command).length, 2);
});

test('renderTargetedChecks reports the exit, confidence and skips', () => {
    const text = renderTargetedChecks({ confidence: 'medium', results: [{ command: 'npm test', code: 1, output: '1 failing' }], skipped: [{ command: 'npm run lint', reason: 'over the 3-check cap' }] });
    assert.match(text, /confidence: medium/);
    assert.match(text, /exit 1/);
    assert.match(text, /Skipped: npm run lint \(over the 3-check cap\)/);
    assert.equal(renderTargetedChecks({ results: [] }), '');
});
