import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveGeneration, effectiveMaxSteps, effortPlanSummary, readEffortPlan } from './effort-plan.mjs';

test('readEffortPlan accepts a bounded plan and ignores unusable numbers', () => {
    const plan = readEffortPlan({ AGENT_EFFORT_PLAN: JSON.stringify({ tier: 'thorough', temperature: 0.2, stepBudget: 90, phases: ['advisor', 'verifier'], reasons: ['a', 7] }) });
    assert.deepEqual(plan, { tier: 'thorough', temperature: 0.2, stepBudget: 90, phases: ['advisor', 'verifier'], reasons: ['a'] });
    assert.deepEqual(readEffortPlan({ AGENT_EFFORT_PLAN: JSON.stringify({ tier: 'x', temperature: 3, stepBudget: 1 }) }), { tier: 'x' });
    assert.equal(readEffortPlan({ AGENT_EFFORT_PLAN: 'not json' }), null);
    assert.equal(readEffortPlan({}), null);
    assert.equal(readEffortPlan({ AGENT_EFFORT_PLAN: JSON.stringify({ stepBudget: 9_999 }) }).stepBudget, 500);
});

test('effectiveMaxSteps only lowers the configured cap and never goes below five', () => {
    assert.equal(effectiveMaxSteps(60, { stepBudget: 30 }), 30);
    assert.equal(effectiveMaxSteps(60, { stepBudget: 120 }), 60);
    assert.equal(effectiveMaxSteps(60, null), 60);
    assert.equal(effectiveMaxSteps(60, { stepBudget: 1 }), 5);
    assert.equal(effectiveMaxSteps(NaN, { stepBudget: 30 }), 30);
});

test('effectiveGeneration lets the provider temperature win and falls back to the effort tier', () => {
    assert.deepEqual(effectiveGeneration({ temperature: 0.7 }, { temperature: 0.2 }), { temperature: 0.7 });
    assert.deepEqual(effectiveGeneration({}, { temperature: 0.2 }), { temperature: 0.2 });
    assert.deepEqual(effectiveGeneration({ maxTokens: 1000 }, null), { maxTokens: 1000 });
});

test('effortPlanSummary names the effective values', () => {
    assert.match(effortPlanSummary({ tier: 'standard', phases: ['verifier'] }, { maxSteps: 40, temperature: 0.3 }), /standard \(40 steps, temperature 0.3, phases verifier\)/);
    assert.match(effortPlanSummary(null, { maxSteps: 60 }), /effort unset/);
});
