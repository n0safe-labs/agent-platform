import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { runAgent } from './agent-loop.mjs';
import { createTools } from './tools.mjs';

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const usage = { prompt_tokens: 400, completion_tokens: 500 };
const answer = (content, withUsage = false) => ({ choices: [{ message: { role: 'assistant', content } }], ...(withUsage ? { usage } : {}) });
const call = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const env = { PATH: process.env.PATH, HOME: tmpdir() };
const base = { model: 'm', baseUrl: 'http://r/v1', sleepImpl: async () => {}, selfCheck: false };

const dirs = [];
after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
async function workspace(files = {}) {
    const root = await mkdtemp(path.join(tmpdir(), 'native-safeguards-'));
    dirs.push(root);
    for (const [name, content] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(root, name)), { recursive: true });
        await writeFile(path.join(root, name), content);
    }
    return root;
}

function model(steps, seen = []) {
    return async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        const next = steps.shift();
        if (!next) throw new Error('no more scripted responses');
        return next instanceof Response ? next : json(next);
    };
}

const collector = () => {
    const notices = [];
    const cards = [];
    return { notices, cards, emit: { delta() {}, toolStart() {}, toolEnd() {}, notice: (note) => notices.push(note), present: (card) => cards.push(card) } };
};

test('arguments are repaired before dispatch, reported, and the call succeeds', async () => {
    const root = await workspace({ 'a.txt': 'hello repaired path\n' });
    const seen = [];
    const { notices, cards, emit } = collector();
    const result = await runAgent({
        ...base,
        prompt: 'read it',
        tools: createTools({ root, env }),
        emit,
        workspaceRoot: root,
        fetchImpl: model([call('r1', 'read_file', { path: '"a.txt"' }), answer('Read.')], seen),
    });
    assert.equal(result.summary.startsWith('Read.'), true);
    const notice = notices.find((note) => note.kind === 'runtime_features' && note.feature === 'tool_args_repaired');
    assert.ok(notice);
    assert.equal(notice.repairs[0].kind, 'extra-quotes');
    const toolMessage = seen[1].messages.find((message) => message.role === 'tool');
    assert.match(toolMessage.content, /hello repaired path/);
    assert.match(toolMessage.content, /your arguments were repaired/);
    const card = cards.find((entry) => entry.key === 'runtime-features');
    assert.ok(card);
    assert.match(card.body, /agent-runtime-features/);
    assert.match(card.body, /"tool":"read_file"/);
});

test('an oversized tool output is summarised before the model sees it, and the raw output is kept', async () => {
    const lines = Array.from({ length: 900 }, (_, index) => `line ${index} ${index === 500 ? 'ERROR: boom' : 'ok'}`);
    const root = await workspace({ 'big.txt': lines.join('\n') });
    const seen = [];
    const { notices, cards, emit } = collector();
    const result = await runAgent({
        ...base,
        prompt: 'run it',
        tools: createTools({ root, env }),
        emit,
        workspaceRoot: root,
        toolOutputBudget: 600,
        fetchImpl: model([call('c1', 'run_command', { command: 'cat big.txt' }), answer('Ran.')], seen),
    });
    assert.equal(result.summary.startsWith('Ran.'), true);
    const toolMessage = seen[1].messages.find((message) => message.role === 'tool');
    assert.match(toolMessage.content, /summarised output of run_command/);
    assert.match(toolMessage.content, /lines that look like errors/);
    assert.match(toolMessage.content, /full output: \.agent-artifacts\/tool-outputs\//);
    const summaryNotice = notices.find((note) => note.kind === 'runtime_features' && note.feature === 'tool_output_summarised');
    assert.ok(summaryNotice);
    await access(path.join(root, summaryNotice.rawPath));
    assert.match(await readFile(path.join(root, summaryNotice.rawPath), 'utf8'), /line 899 ok/);
    assert.ok(cards.some((card) => card.key === 'runtime-features' && /Outputs summarised/.test(JSON.stringify(card.facts))));
});

test('a failing targeted check buys exactly one repair turn, then the remaining failure is reported', async () => {
    const root = await workspace({ 'calc.py': 'def add(a, b):\n    return a - b\n' });
    const seen = [];
    const { notices, emit } = collector();
    const failing = { results: [{ command: 'npm test', kind: 'test', code: 1, output: 'AssertionError: expected 5 but got 1' }], skipped: [], confidence: 'high' };
    let checks = 0;
    const result = await runAgent({
        ...base,
        selfCheck: true,
        prompt: 'fix add',
        tools: createTools({ root, env }),
        emit,
        workspaceRoot: root,
        changedFiles: async () => [{ status: 'M', path: 'calc.py' }],
        targetedChecks: async () => {
            checks += 1;
            return failing;
        },
        fetchImpl: model([
            call('w1', 'write_file', { path: 'calc.py', content: 'def add(a, b):\n    return a + b\n' }),
            answer('first attempt'),
            answer('second attempt'),
        ], seen),
    });
    assert.equal(checks, 2, 'the checks run once to trigger and once to report');
    assert.match(result.summary, /^second attempt/);
    assert.match(result.summary, /Remaining check failures after one repair turn/);
    assert.match(result.summary, /npm test/);
    const repairPrompt = seen[2].messages.at(-1).content;
    assert.match(repairPrompt, /one repair turn/i);
    assert.match(repairPrompt, /AssertionError: expected 5 but got 1/);
    assert.deepEqual(notices.filter((note) => note.kind === 'targeted_checks').map((note) => note.failed), [1]);
    assert.equal(notices.filter((note) => note.kind === 'targeted_checks_remaining').length, 1);
    assert.ok(notices.some((note) => note.kind === 'runtime_features' && note.feature === 'test_fix_loop'));
    assert.ok(notices.some((note) => note.kind === 'runtime_features' && note.feature === 'test_fix_remaining'));
});

test('a similar past failure is injected before the risky call, as a note ahead of the tool batch', async () => {
    const root = await workspace({ 'package-lock.json': '{}\n' });
    const seen = [];
    const { notices, cards, emit } = collector();
    const result = await runAgent({
        ...base,
        prompt: 'clean up',
        tools: createTools({ root, env }),
        emit,
        workspaceRoot: root,
        failureMemory: [{ id: 'lock', title: 'Deleting the lockfile breaks installs', detail: 'Regenerate it instead of deleting it', paths: ['package-lock.json'], tools: ['delete_file'] }],
        fetchImpl: model([call('d1', 'delete_file', { path: 'package-lock.json' }), answer('Removed.')], seen),
    });
    assert.equal(result.summary.startsWith('Removed.'), true);
    const messages = seen[1].messages;
    const warning = messages.findIndex((message) => message.role === 'user' && /Before you act/.test(String(message.content)));
    const assistant = messages.findIndex((message) => message.role === 'assistant' && Array.isArray(message.tool_calls));
    assert.ok(warning >= 0 && warning < assistant, 'the warning precedes the tool batch');
    assert.match(messages[warning].content, /Deleting the lockfile breaks installs/);
    const notice = notices.find((note) => note.kind === 'runtime_features' && note.feature === 'failure_memory');
    assert.deepEqual(notice.ids, ['lock']);
    assert.ok(cards.some((card) => card.key === 'runtime-features' && /Failure warnings/.test(JSON.stringify(card.facts))));
});

test('a low-risk phase switches to the cheaper model under pressure; a quality phase never does', async () => {
    const root = await workspace({ 'a.txt': 'x\n' });
    const run = async (phaseName) => {
        const seen = [];
        const { notices, emit } = collector();
        await runAgent({
            ...base,
            prompt: 'go',
            tools: createTools({ root, env }),
            emit,
            workspaceRoot: root,
            stop: { tokenBudget: 1000 },
            budgets: { phases: [{ name: phaseName, steps: 6 }] },
            costPolicy: { enabled: true, cheapModel: 'cheap', threshold: 0.5, safePhases: ['plan', 'implement'] },
            fetchImpl: model([{ ...call('r1', 'read_file', { path: 'a.txt' }), usage }, answer('Done.', true)], seen),
        });
        return { seen, notices };
    };
    // A tool-call first keeps the run going: the usage from step 1 raises the pressure before step 2.
    const plan = await run('plan');
    assert.equal(plan.seen[1].model, 'cheap', 'the plan phase moved to the cheap model');
    assert.equal(plan.seen[0].model, 'm');
    assert.ok(plan.notices.some((note) => note.kind === 'runtime_features' && note.feature === 'model_downgraded' && note.to === 'cheap'));

    const implement = await run('implement');
    assert.equal(implement.seen[0].model, 'm');
    assert.equal(implement.seen[1].model, 'm', 'the implementation phase keeps its model');
    assert.equal(implement.notices.some((note) => note.feature === 'model_downgraded'), false);
});
