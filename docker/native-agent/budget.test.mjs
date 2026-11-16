import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountContext, budgetCard, chooseCompaction, pruningPreview, sectionOfMessage } from './budget.mjs';

const message = (role, content, extra = {}) => ({ role, content, ...extra });
const big = 'x'.repeat(2_000);

test('accountContext separates system, history, tools, memory and knowledge, bounded by the budget', () => {
    const messages = [
        message('system', big),
        message('user', '## Task\nDo it'),
        message('assistant', 'decision', { tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{}' } }] }),
        message('tool', big, { tool_call_id: 'c1' }),
        message('user', '## What the platform knows\n- a memory'),
        message('user', '## Knowledge\n- a page'),
    ];
    const report = accountContext({ messages, definitions: [{ type: 'function', function: { name: 'read_file' } }], budgetTokens: 1_000 });
    const byName = Object.fromEntries(report.sections.map((section) => [section.name, section.tokens]));
    assert.equal(byName.system, 500);
    assert.ok(byName.tools > 500);
    assert.ok(byName.memory > 0);
    assert.ok(byName.knowledge > 0);
    assert.equal(report.total, report.sections.reduce((sum, section) => sum + section.tokens, 0));
    assert.equal(report.overBudget, true);
    assert.equal(report.largest.name, 'tools');
    assert.equal(report.sections.reduce((sum, section) => sum + section.pct, 0).toFixed(5), '1.00000');
    assert.equal(sectionOfMessage(message('tool', 'x')), 'tools');
});

test('pruningPreview counts stubbable old results and the summarisable span', () => {
    const messages = [message('system', 's'), message('user', 'task')];
    for (let index = 0; index < 12; index++) {
        messages.push(message('assistant', `decision ${index}`, { tool_calls: [{ id: `c${index}`, function: { name: 'read_file', arguments: JSON.stringify({ path: `f${index}.ts` }) } }] }));
        messages.push(message('tool', `${big}${index}`, { tool_call_id: `c${index}` }));
    }
    const preview = pruningPreview({ messages, budgetTokens: 5_000 });
    assert.ok(preview.stubs > 0);
    assert.ok(preview.stubReclaimTokens > 0);
    assert.ok(preview.summarisable);
    assert.ok(preview.summaryReclaimTokens > 0);
    assert.equal(preview.reclaimableTokens, preview.stubReclaimTokens + preview.summaryReclaimTokens);
    assert.ok(preview.projectedTokens < preview.stubReclaimTokens + preview.summaryReclaimTokens + preview.projectedTokens);
});

test('chooseCompaction picks stub when tools dominate and nothing when there is room', () => {
    const roomy = accountContext({ messages: [message('system', 'short')], budgetTokens: 10_000 });
    assert.equal(chooseCompaction(roomy, pruningPreview({ messages: [message('system', 'short')] })), 'none');
    const tools = accountContext({ messages: [message('system', 's'), message('tool', big)], budgetTokens: 100 });
    assert.equal(chooseCompaction(tools, { stubs: 1, summarisable: null }), 'stub');
    const history = accountContext({ messages: [message('system', 's'), message('user', big), message('assistant', big)], budgetTokens: 100 });
    assert.equal(chooseCompaction(history, { stubs: 0, summarisable: { start: 2, end: 4 } }), 'summarise');
});

test('budgetCard carries the sections and the pruning preview in a readable fence', () => {
    const report = accountContext({ messages: [message('system', big)], budgetTokens: 100 });
    const preview = pruningPreview({ messages: [message('system', big)] });
    const card = budgetCard(report, preview);
    assert.equal(card.key, 'context-budget');
    assert.equal(card.tone, 'warning');
    assert.equal(card.table.rows[0][0], 'system');
    assert.match(card.body, /```agent-budget/);
    assert.equal(JSON.parse(/```agent-budget\n([\s\S]*?)```/.exec(card.body)[1]).total, report.total);
});
