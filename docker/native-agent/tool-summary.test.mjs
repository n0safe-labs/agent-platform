import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { compactToolOutput, readToolOutputBudget, spillPath, summarizeToolOutput } from './tool-summary.mjs';

const dirs = [];
after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const big = (lines) => Array.from({ length: lines }, (_, index) => `line ${index} ${index === 120 ? 'ERROR: connection refused' : 'ok'}`).join('\n');

test('an oversized output gets counts, the first lines, the last lines and the error lines', () => {
    const text = big(400);
    const { summary, stats } = summarizeToolOutput(text, { tool: 'run_tests', budgetChars: 500, first: 3, last: 2 });
    assert.equal(stats.chars, text.length);
    assert.equal(stats.lines, 400);
    assert.ok(stats.errors >= 1);
    assert.match(summary, /summarised output of run_tests: \d+ chars, 400 lines/);
    assert.match(summary, /first 3 lines:/);
    assert.match(summary, /last 2 lines:/);
    assert.match(summary, /121: line 120 ERROR: connection refused/);
    assert.match(summary, /lines that look like errors/);
});

test('a small output is not worth a summary but still shapes cleanly', () => {
    const { summary, stats } = summarizeToolOutput('ok\ndone', { budgetChars: 5000 });
    assert.equal(stats.errors, 0);
    assert.match(summary, /no line looked like an error/);
});

test('the raw output is spilled to the artifact folder and named stably per text', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'native-summary-'));
    dirs.push(root);
    const text = big(600);
    const first = await compactToolOutput(root, text, { tool: 'run_command', budgetChars: 400 });
    assert.ok(first.rawPath);
    assert.match(first.rawPath, /^\.agent-artifacts\/tool-outputs\/\d+-run_command-[a-f0-9]{12}\.txt$/);
    assert.equal(await readFile(path.join(root, first.rawPath), 'utf8'), text);
    assert.match(first.summary, new RegExp(`full output: ${first.rawPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.equal(spillPath(text, { tool: 'run_command', now: 7 }), spillPath(text, { tool: 'run_command', now: 7 }));
});

test('the inline budget is bounded and defaults safely', () => {
    assert.equal(readToolOutputBudget({}), 12_000);
    assert.equal(readToolOutputBudget({ AGENT_TOOL_OUTPUT_BUDGET_CHARS: '10' }), 2_000);
    assert.equal(readToolOutputBudget({ AGENT_TOOL_OUTPUT_BUDGET_CHARS: '999999' }), 20_000);
});
