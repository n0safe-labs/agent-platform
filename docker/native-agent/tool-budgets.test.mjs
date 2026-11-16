import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TOOL_BUDGETS, ToolBudgetTracker, readToolBudgets, refusalText } from './tool-budgets.mjs';

const tracker = (budgets, warnAt = 0.8) => new ToolBudgetTracker({ enabled: true, budgets, warnAt });

test('readToolBudgets parses JSON, merges call and time quotas, and stays off by default', () => {
    assert.equal(readToolBudgets({}).enabled, false);
    assert.equal(readToolBudgets({ AGENT_TOOL_BUDGETS: '{not json' }).enabled, false);
    const custom = readToolBudgets({ AGENT_TOOL_BUDGETS: JSON.stringify({ run_command: { calls: 10, ms: 60_000 }, read_file: 5 }), AGENT_TOOL_BUDGET_WARN: '0.5' });
    assert.equal(custom.enabled, true);
    assert.equal(custom.warnAt, 0.5);
    assert.deepEqual(custom.budgets.run_command, { calls: 10, ms: 60_000 });
    assert.deepEqual(custom.budgets.read_file, { calls: 5 });
    const defaults = readToolBudgets({ AGENT_TOOL_BUDGETS: 'default' });
    assert.ok(defaults.budgets.run_command.calls === DEFAULT_TOOL_BUDGETS.run_command.calls);
});

test('warns once at 80% and refuses the call that would cross 100%', () => {
    const budgets = tracker({ read_file: { calls: 5 } });
    const warnings = [];
    for (let call = 0; call < 4; call++) {
        assert.equal(budgets.before('read_file').allowed, true);
        const { warning } = budgets.after('read_file', 10);
        if (warning) warnings.push(warning);
    }
    assert.equal(warnings.length, 1, 'warning fires on the call that reaches 4/5 = 80%');
    assert.equal(warnings[0].pct, 0.8);
    assert.equal(budgets.before('read_file').allowed, true, 'the fifth call still fits the quota');
    budgets.after('read_file', 10);
    const verdict = budgets.before('read_file');
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.kind, 'calls');
    budgets.refuse(verdict);
    assert.match(refusalText(verdict), /budget for read_file is exhausted/);
    assert.equal(budgets.snapshot().refused, 1);
});

test('a time quota refuses by elapsed milliseconds and unbudgeted tools always run', () => {
    const budgets = tracker({ run_command: { ms: 1_000 }, search: { calls: 2 } });
    budgets.after('run_command', 1_000);
    const verdict = budgets.before('run_command');
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.kind, 'time');
    assert.equal(budgets.before('write_file').allowed, true);
    assert.equal(budgets.after('write_file', 5).warning, undefined);
    assert.equal(budgets.before('search').allowed, true);
});

test('the card carries the table, tone and the refused count in a fence', () => {
    const budgets = tracker({ run_command: { calls: 2, ms: 1_000 } });
    budgets.after('run_command', 500);
    budgets.refuse(budgets.before('run_command'));
    const card = budgets.card();
    assert.equal(card.key, 'tool-budgets');
    assert.equal(card.table.rows[0][0], 'run_command');
    assert.equal(card.tone, 'info');
    assert.match(card.body, /1 call refused/);
    assert.equal(new ToolBudgetTracker({ enabled: false }).card(), null);
});
