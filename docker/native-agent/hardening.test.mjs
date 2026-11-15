import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { runAgent } from './agent-loop.mjs';
import { parseCoverageBaseline, parseCoveragePercent } from './coverage.mjs';
import { defaultCoverageCommand, discoverProjectCommands } from './project-info.mjs';
import { callToolWithPolicy, FALLBACK_GRAPH } from './retry-policy.mjs';
import { createTools } from './tools.mjs';
import { AssumptionLedger, QuestionBudget, buildAssumption, evaluateContract, normalizeTaskContract, renderTaskContract, resolveTaskContract } from './task-contract.mjs';
import { ToolPolicy, readToolPolicyConfig } from './tool-policy.mjs';

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const toolCall = (id, name, args) => json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const answer = (content) => json({ choices: [{ message: { role: 'assistant', content } }] });
const env = { PATH: process.env.PATH, HOME: tmpdir() };
const base = { model: 'm', baseUrl: 'http://r/v1', sleepImpl: async () => {} };

const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});
async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-hardening-'));
    madeDirs.push(root);
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'calc.mjs'), 'export const add = (a, b) => a + b;\n');
    return root;
}
const collector = () => {
    const notices = [];
    return { notices, emit: { delta() {}, toolStart() {}, toolEnd() {}, notice: (notice) => notices.push(notice) } };
};
const scripted = (steps, seen = []) => async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const next = steps.shift();
    if (!next) throw new Error('no more scripted responses');
    return next instanceof Response ? next : json(next);
};

test('task contract: rejects empty ones, renders every section, and reads the fenced prompt block', () => {
    assert.match(normalizeTaskContract({}).error, /goal/);
    assert.match(normalizeTaskContract({ goal: 'do it' }).error, /acceptance check/);
    const good = normalizeTaskContract({
        goal: 'fix add',
        constraints: ['no new deps'],
        nonGoals: ['do not refactor'],
        acceptanceChecks: ['the add test passes', { type: 'file_exists', path: 'src/add.mjs' }],
    });
    assert.equal(good.error, undefined);
    const rendered = renderTaskContract(good.contract);
    assert.match(rendered, /Goal:\*\* fix add/);
    assert.match(rendered, /Constraints:\*\*\n- no new deps/);
    assert.match(rendered, /Non-goals[^\n]*\n- do not refactor/);
    assert.match(rendered, /Acceptance checks[\s\S]*the add test passes[\s\S]*src\/add\.mjs/);

    const prompt = 'do the task\n```agent-contract\n{"goal":"g","acceptanceChecks":["manual review"]}\n```';
    assert.equal(resolveTaskContract({ prompt }).goal, 'g');
    assert.throws(() => resolveTaskContract({ prompt: '```agent-contract\n{"goal":""}\n```' }), /Invalid task contract/);
    assert.throws(() => resolveTaskContract({ contract: {} }), /Invalid task contract/);
});

test('contract checks are evaluated by the platform, and the loop stops on a satisfied structured contract', async () => {
    const root = await workspace();
    const passing = await evaluateContract({ acceptanceChecks: [{ type: 'file_exists', path: 'src/calc.mjs' }, { type: 'file_contains', path: 'src/calc.mjs', text: 'a + b' }, { type: 'command', command: 'node -e "process.exit(0)"' }] }, { root });
    assert.equal(passing.satisfied, true);
    assert.deepEqual(passing.results.map((entry) => entry.status), ['passed', 'passed', 'passed']);
    const manual = await evaluateContract({ acceptanceChecks: ['a person checks the wording'] }, { root });
    assert.equal(manual.satisfied, false);

    const seen = [];
    const result = await runAgent({
        ...base, prompt: 'create the marker', tools: createTools({ root, env }), emit: collector().emit, selfCheck: false,
        workspaceRoot: root,
        contract: { goal: 'create done.txt', acceptanceChecks: [{ type: 'file_exists', path: 'done.txt' }] },
        fetchImpl: scripted([toolCall('w', 'write_file', { path: 'done.txt', content: 'ok' }), answer('should not be needed')], seen),
    });
    assert.equal(result.stopped?.reason, 'success');
    assert.match(result.summary, /Stopped early \(success\)/);
    assert.match(result.summary, /Contract checks[\s\S]*PASS `done\.txt` exists/);
    assert.equal(await readFile(path.join(root, 'done.txt'), 'utf8'), 'ok');
    assert.ok(seen[0].messages[1].content.includes('## Task contract'));
});

test('a recorded assumption is shared: it reaches the final summary and the result for the reviewer', async () => {
    const root = await workspace();
    const { notices, emit } = collector();
    const result = await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit, selfCheck: false,
        fetchImpl: scripted([toolCall('a', 'record_assumption', { statement: 'The API treats empty as nil', reason: 'the ticket does not say', confidence: 'low' }), answer('Done.')]),
    });
    assert.equal(result.summary, 'Done.\n\n---\n**Assumptions** (recorded by the agent; verify them before trusting the change):\n- [low] The API treats empty as nil (the ticket does not say)');
    assert.deepEqual(result.assumptions.map((entry) => entry.statement), ['The API treats empty as nil']);
    assert.ok(notices.some((notice) => notice.kind === 'assumption_recorded' && notice.text === 'The API treats empty as nil'));

    const ledger = new AssumptionLedger();
    assert.ok(ledger.record(buildAssumption({ statement: 'same' }).assumption));
    assert.ok(ledger.record(buildAssumption({ statement: 'same' }).assumption), 'a duplicate is kept once');
    assert.equal(ledger.list().length, 1);
    assert.equal(buildAssumption({ statement: '  ' }).error !== undefined, true);
});

test('question budget: the cap is enforced, and the refused question forces a recorded assumption', async () => {
    const budget = new QuestionBudget({ limit: 1 });
    assert.deepEqual(budget.take(), { allowed: true, used: 1, limit: 1, remaining: 0 });
    assert.equal(budget.take().allowed, false);

    const root = await workspace();
    const { notices, emit } = collector();
    const result = await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit, selfCheck: false, questionBudget: 0,
        fetchImpl: scripted([toolCall('q', 'request_information', { questions: ['Which database?'] }), answer('Assumed Postgres.')]),
    });
    assert.match(result.summary, /Assumed Postgres\./);
    assert.match(result.summary, /\*\*Assumptions\*\*[\s\S]*Proceeding without an answer to: Which database\?/);
    assert.ok(notices.some((notice) => notice.kind === 'question_budget_exhausted' && notice.assumption.includes('Which database?')));
    assert.equal(result.questions, undefined);
});

test('synthesize_test reads the target, writes one focused test, never overwrites by default and never runs it', async () => {
    const root = await workspace();
    const tools = createTools({ root, env });
    const content = "import assert from 'node:assert/strict';\nimport { add } from './calc.mjs';\nassert.equal(add(2, 3), 5);\n";
    const made = await tools.call('synthesize_test', JSON.stringify({ path: 'src/calc.mjs', content }));
    assert.equal(made.ok, true);
    assert.match(made.output, /Synthesized src\/calc\.test\.mjs/);
    assert.match(made.output, /does NOT run tests/);
    assert.equal(await readFile(path.join(root, 'src', 'calc.test.mjs'), 'utf8'), content);

    assert.equal((await tools.call('synthesize_test', JSON.stringify({ path: 'src/calc.mjs', content }))).ok, false, 'no overwrite by default');
    assert.equal((await tools.call('synthesize_test', JSON.stringify({ path: 'src/calc.mjs', content, overwrite: true }))).ok, true);
    assert.equal((await tools.call('synthesize_test', JSON.stringify({ path: 'src/missing.mjs', content }))).ok, false, 'reads the target first');
    assert.equal((await tools.call('synthesize_test', JSON.stringify({ path: 'src/calc.mjs', content: 'assert.ok(true);\n' }))).ok, false, 'must reference the target');

    const readOnly = createTools({ root, env, readOnly: true });
    assert.ok(!readOnly.names.includes('synthesize_test'));
});

test('coverage_delta parses a report, compares a baseline, and says clearly when it is unsupported', async () => {
    const root = await workspace();
    const tools = createTools({ root, env });
    await writeFile(path.join(root, 'coverage-baseline.json'), JSON.stringify({ total: { lines: { pct: 75 } } }));
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'test:coverage': 'echo "All files | 80.5 | 70 | 85"' } }));
    assert.equal(defaultCoverageCommand(await discoverProjectCommands(root)).command, 'npm run test:coverage');
    const command = `node -e 'console.log("All files | 80.5 | 70 | 85")'`;
    const report = await tools.call('coverage_delta', JSON.stringify({ command }));
    assert.equal(report.ok, true);
    const parsed = JSON.parse(report.output);
    assert.equal(parsed.coverage_percent, 80.5);
    assert.equal(parsed.baseline_percent, 75);
    assert.equal(parsed.delta_percent, 5.5);
    assert.equal(parsed.improved, true);
    assert.equal(parsed.baseline_file, 'coverage-baseline.json');

    await rm(path.join(root, 'package.json'));
    const unsupported = await tools.call('coverage_delta', '{}');
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.output, /unsupported here: no coverage command/);
    assert.equal(parseCoveragePercent('TOTAL 100 20 80%'), 80);
    assert.equal(parseCoveragePercent('All files | 91.25 | 80 | 95'), 91.25);
    assert.equal(parseCoverageBaseline('84.5%'), 84.5);
    assert.equal(parseCoverageBaseline('{"percent":88}'), 88);
});

test('fallback graph: browser unavailable becomes one bounded HTTP GET, never a chain', async () => {
    const calls = [];
    const tools = {
        names: ['browser_open', 'http_request'],
        async call(name, raw) {
            calls.push(name);
            if (name === 'browser_open') return { ok: false, output: 'The browser is not installed in this worker (playwright-core or chromium is missing)' };
            return { ok: true, output: `GET ${JSON.parse(raw).url}` };
        },
    };
    const result = await callToolWithPolicy(tools, 'browser_open', JSON.stringify({ url: 'http://example.test/' }), { config: { attempts: 1 }, sleepImpl: async () => {} });
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.fallbackName, 'http_request');
    assert.equal(result.outcome.output, 'GET http://example.test/');
    assert.deepEqual(calls, ['browser_open', 'http_request']);
    assert.match(FALLBACK_GRAPH.search.note, /rg then grep/);
    assert.ok(FALLBACK_GRAPH.run_tests.discovery);

    const down = {
        names: ['browser_open', 'http_request'],
        async call(name) { calls.push(name); return { ok: false, output: name === 'browser_open' ? 'browser is not installed' : 'http also failed' }; },
    };
    calls.length = 0;
    const bounded = await callToolWithPolicy(down, 'browser_open', JSON.stringify({ url: 'http://example.test/' }), { config: { attempts: 1 }, sleepImpl: async () => {} });
    assert.equal(bounded.fallbackUsed, true);
    assert.equal(bounded.outcome.output, 'http also failed');
    assert.deepEqual(calls, ['browser_open', 'http_request'], 'one alternate, no recursion');
});

test('tool policy: destructive shells are denied unless allowed, repeats and totals are capped, and the audit note is appended', async () => {
    const denied = new ToolPolicy({});
    const verdict = denied.check({ tool: 'run_command', args: { command: 'rm -rf /' }, step: 2 });
    assert.equal(verdict.allowed, false);
    assert.match(verdict.output, /destructive pattern/);
    assert.match(denied.section(), /step 2: run_command denied — destructive pattern/);

    const allowed = new ToolPolicy({ allowDestructivePatterns: ['remove root or home'] });
    assert.equal(allowed.check({ tool: 'run_command', args: { command: 'rm -rf /' } }).allowed, true);
    assert.equal(new ToolPolicy({ repeatLimit: 2 }).check({ tool: 'read_file', args: { path: 'x' } }).allowed, true);
    const repeat = new ToolPolicy({ repeatLimit: 2 });
    repeat.check({ tool: 'read_file', args: { path: 'x' } });
    repeat.check({ tool: 'read_file', args: { path: 'x' } });
    assert.equal(repeat.check({ tool: 'read_file', args: { path: 'x' } }).allowed, false, 'third identical call is capped');
    const limited = new ToolPolicy({ limits: { run_command: 1 } });
    assert.equal(limited.check({ tool: 'run_command', args: { command: 'echo one' } }).allowed, true);
    assert.equal(limited.check({ tool: 'run_command', args: { command: 'echo two' } }).allowed, false);
    assert.equal(readToolPolicyConfig({ AGENT_ALLOW_DESTRUCTIVE: '1', AGENT_TOOL_REPEAT_LIMIT: '7', AGENT_TOOL_LIMITS: '{"run_command":2}' }).repeatLimit, 7);

    const root = await workspace();
    const target = path.join(root, 'keep.txt');
    await writeFile(target, 'keep');
    const { notices, emit } = collector();
    const result = await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit, selfCheck: false,
        toolPolicy: {},
        fetchImpl: scripted([toolCall('d', 'run_command', { command: 'rm -rf *' }), answer('Could not delete; stopped.')]),
    });
    assert.equal(await readFile(target, 'utf8'), 'keep', 'the denied command never ran');
    assert.ok(notices.some((notice) => notice.kind === 'tool_policy' && notice.tool === 'run_command'));
    assert.match(result.summary, /\*\*Tool policy audit\*\*[\s\S]*run_command denied/);
});

test('no-progress escalation warns one idle step before the stop and keeps the structured reason', async () => {
    const root = await workspace();
    const { notices, emit } = collector();
    const result = await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit, selfCheck: false, maxSteps: 10,
        stop: { noProgressLimit: 3 },
        fetchImpl: async () => toolCall('c', 'list_files', {}),
    });
    assert.equal(result.stopped?.reason, 'no_progress');
    assert.ok(notices.some((notice) => notice.kind === 'no_progress_escalation'));
    assert.match(result.summary, /Stopped early \(no_progress\)/);
});
