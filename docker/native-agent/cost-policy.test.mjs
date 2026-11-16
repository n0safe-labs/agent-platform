import assert from 'node:assert/strict';
import test from 'node:test';
import { CostAwareModelChooser, QUALITY_CRITICAL_PHASES, budgetPressure, decideModel, readCostPolicy } from './cost-policy.mjs';

test('the downgrade is off unless a cheap model is configured', () => {
    assert.deepEqual(readCostPolicy({}), { enabled: false, cheapModel: '', threshold: 0.8, safePhases: ['plan', 'explore'] });
    const policy = readCostPolicy({ AGENT_MODEL_DOWNGRADE: 'cheap-1' });
    assert.equal(policy.enabled, true);
    assert.equal(policy.cheapModel, 'cheap-1');
    const json = readCostPolicy({ AGENT_MODEL_DOWNGRADE: JSON.stringify({ model: 'cheap-2', threshold: 5, phases: ['plan', 'implement', 'verify'] }) });
    assert.equal(json.threshold, 1);
    assert.deepEqual(json.safePhases, ['plan'], 'quality-critical phases are never downgradable');
});

test('pressure is the tightest of tokens, time and steps', () => {
    assert.equal(budgetPressure({ used: { total: 90 }, tokenBudget: 100 }), 0.9);
    assert.equal(budgetPressure({ elapsedMs: 50, timeBudgetMs: 100 }), 0.5);
    assert.equal(budgetPressure({ step: 8, maxSteps: 10 }), 0.8);
    assert.equal(budgetPressure({}), 0);
    assert.equal(budgetPressure({ used: { total: 200 }, tokenBudget: 100 }), 1);
});

test('a low-risk phase downgrades under pressure; a quality phase never does', () => {
    const policy = readCostPolicy({ AGENT_MODEL_DOWNGRADE: JSON.stringify({ model: 'cheap', threshold: 0.7 }) });
    assert.deepEqual(decideModel({ phase: 'plan', baseModel: 'strong', policy, pressure: 0.9 }), { model: 'cheap', downgraded: true, reason: 'budget pressure 90%' });
    assert.equal(decideModel({ phase: 'plan', baseModel: 'strong', policy, pressure: 0.3 }).downgraded, false);
    assert.equal(decideModel({ phase: 'implement', baseModel: 'strong', policy, pressure: 1 }).model, 'strong');
    assert.equal(decideModel({ phase: 'implement', baseModel: 'strong', policy, pressure: 1 }).reason, 'quality-critical');
    assert.equal(decideModel({ phase: null, baseModel: 'strong', policy, pressure: 1 }).model, 'strong');
    assert.ok(QUALITY_CRITICAL_PHASES.has('verify'));
    assert.equal(decideModel({ phase: 'plan', baseModel: 'strong', policy: null, pressure: 1 }).model, 'strong');
});

test('the chooser records a switch once per phase, not on every step', () => {
    const chooser = new CostAwareModelChooser(readCostPolicy({ AGENT_MODEL_DOWNGRADE: 'cheap' }));
    const first = chooser.choose({ phase: 'plan', baseModel: 'strong', pressure: 0.95 });
    assert.equal(first.changed, true);
    const second = chooser.choose({ phase: 'plan', baseModel: 'strong', pressure: 0.96 });
    assert.equal(second.changed, false);
    assert.equal(chooser.switches.length, 1);
    assert.deepEqual(chooser.switches[0], { phase: 'plan', from: 'strong', to: 'cheap', reason: 'budget pressure 95%', at: 1 });
    const quality = chooser.choose({ phase: 'verify', baseModel: 'strong', pressure: 1 });
    assert.equal(quality.model, 'strong');
    assert.equal(quality.changed, false);
});
