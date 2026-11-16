import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizePlanGraph, orderPlanSteps, planAck, planCard, planFromCard, planProgress } from './plan-graph.mjs';

test('normalizePlanGraph keeps ids, status, dependencies and disabled steps', () => {
    const { plan } = normalizePlanGraph({ goal: 'Ship it', steps: [{ id: 'a', title: 'Read code' }, { title: 'Write fix', dependsOn: ['a'], status: 'in_progress' }, { id: 'c', title: 'Skip docs', enabled: false }] });
    assert.equal(plan.goal, 'Ship it');
    assert.deepEqual(plan.steps.map((step) => step.id), ['a', 's2', 'c']);
    assert.deepEqual(plan.steps[1].dependsOn, ['a']);
    assert.equal(plan.steps[2].enabled, false);
    assert.equal(normalizePlanGraph({ steps: [] }).error.includes('at least one step'), true);
    assert.equal(normalizePlanGraph({ steps: ['   '] }).error.includes('non-empty title'), true);
});

test('orderPlanSteps puts dependencies first, stays stable and keeps cycles visible', () => {
    const steps = [
        { id: 'deploy', title: 'Deploy', status: 'pending', dependsOn: ['test'] },
        { id: 'code', title: 'Code', status: 'completed', dependsOn: [] },
        { id: 'test', title: 'Test', status: 'pending', dependsOn: ['code'] },
    ];
    assert.deepEqual(orderPlanSteps(steps).map((step) => step.id), ['code', 'test', 'deploy']);
    const cyclic = [
        { id: 'a', title: 'A', dependsOn: ['b'] },
        { id: 'b', title: 'B', dependsOn: ['a'] },
    ];
    assert.deepEqual(orderPlanSteps(cyclic).map((step) => step.id), ['b', 'a']);
});

test('planProgress reports done, the active step, the next unblocked step and blocked ids', () => {
    const steps = [
        { id: 'a', title: 'A', status: 'completed', enabled: true, dependsOn: [] },
        { id: 'b', title: 'B', status: 'pending', enabled: true, dependsOn: ['a'] },
        { id: 'c', title: 'C', status: 'in_progress', enabled: true, dependsOn: ['b'] },
        { id: 'd', title: 'D', status: 'pending', enabled: false, dependsOn: [] },
    ];
    const progress = planProgress(steps);
    assert.equal(progress.done, 1);
    assert.equal(progress.total, 3);
    assert.equal(progress.active.id, 'c');
    assert.equal(progress.next.id, 'b');
    assert.deepEqual(progress.blocked, []);
    assert.equal(progress.disabled, 1);
});

test('planCard carries the graph in a fence and planFromCard reads it back', () => {
    const { plan } = normalizePlanGraph({ steps: [{ id: 'a', title: 'One' }, { id: 'b', title: 'Two', dependsOn: ['a'], status: 'completed' }] });
    const card = planCard(plan);
    assert.equal(card.key, 'plan-graph');
    assert.equal(card.progress.total, 2);
    assert.match(card.body, /```agent-plan/);
    const round = planFromCard(card);
    assert.deepEqual(round.steps.map((step) => step.id), ['a', 'b']);
    assert.deepEqual(round.steps[1].dependsOn, ['a']);
    assert.equal(planFromCard({ key: 'other', body: '' }), null);
    assert.match(planAck(plan), /Plan saved: 1 of 2/);
});
