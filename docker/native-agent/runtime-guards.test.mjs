import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { runAgent } from './agent-loop.mjs';
import { createTools } from './tools.mjs';
import { EditSnapshots } from './edit-snapshots.mjs';

const dirs = [];
after(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }); });
async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-guards-'));
    dirs.push(root);
    return root;
}

const answer = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });
const call = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const collector = () => {
    const cards = [];
    const questions = [];
    return {
        cards,
        questions,
        emit: { delta() {}, toolStart() {}, toolEnd() {}, present: (card) => cards.push(card), notice() {}, questions: (asked) => questions.push(...asked) },
    };
};

function scripted(steps, seen = []) {
    return async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        const next = steps.shift();
        if (!next) throw new Error('no more scripted responses');
        return json(next);
    };
}

test('per-tool budgets warn at 80% and refuse the call that would exceed the quota', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'a.txt'), 'hello');
    const tools = createTools({ root, snapshots: false });
    const emitted = collector();
    const seen = [];
    const result = await runAgent({
        prompt: 'read the same file four times',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        selfCheck: false,
        toolBudgets: { enabled: true, budgets: { read_file: { calls: 2 } }, warnAt: 0.8 },
        fetchImpl: scripted([
            call('r1', 'read_file', { path: 'a.txt' }),
            call('r2', 'read_file', { path: 'a.txt' }),
            call('r3', 'read_file', { path: 'a.txt' }),
            answer('done'),
        ], seen),
    });
    assert.equal(result.summary, 'done');
    assert.equal(result.toolBudgets.refused, 1);
    const refusal = seen[3].messages.find((message) => message.role === 'tool' && /per-run budget for read_file/.test(String(message.content)));
    assert.ok(refusal, 'the refused call is answered with the budget rule');
    assert.ok(emitted.cards.some((card) => card.key === 'tool-budgets' && /Tool budgets/.test(card.title)));
});

test('repository retrieval seeds the task with citable chunks under a token budget', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'billing.ts'), 'export function createInvoice(customer) {\n    return { customer, total: 0 };\n}\n');
    const tools = createTools({ root, snapshots: false });
    const emitted = collector();
    const seen = [];
    const result = await runAgent({
        prompt: 'fix the createInvoice rounding',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        selfCheck: false,
        workspaceRoot: root,
        retrieval: { tokens: 600, topK: 3, maxFiles: 100, chunkLines: 60, overlap: 10 },
        fetchImpl: scripted([answer('done')], seen),
    });
    assert.equal(result.summary, 'done');
    assert.ok(result.retrieval.citations[0].startsWith('billing.ts:1-'));
    const prompt = String(seen[0].messages[1].content);
    assert.match(prompt, /## Repository file retrieval/);
    assert.match(prompt, /billing\.ts:1-\d/);
    assert.ok(emitted.cards.some((card) => card.key === 'retrieval'));
});

test('escalation asks one concise question and pauses the turn instead of guessing', async () => {
    const root = await workspace();
    const tools = createTools({ root, snapshots: false });
    const emitted = collector();
    const seen = [];
    const result = await runAgent({
        prompt: 'choose a deploy order',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        selfCheck: false,
        fetchImpl: scripted([call('h1', 'request_help', { question: 'Should the migration run before the deploy?', assume: 'Run it before.' })], seen),
    });
    assert.equal(result.summary, '');
    assert.deepEqual(result.questions, ['Should the migration run before the deploy?']);
    assert.equal(result.needsHelp.question, 'Should the migration run before the deploy?');
    assert.deepEqual(emitted.questions, ['Should the migration run before the deploy?']);
    assert.ok(emitted.cards.some((card) => card.key === 'needs-help'));
    assert.equal(seen.length, 1, 'the turn ended on the question');
});

test('escalation prefers the host needsHelp hook and does not duplicate the question emit', async () => {
    const root = await workspace();
    const tools = createTools({ root, snapshots: false });
    const cards = [];
    const questions = [];
    const payloads = [];
    const seen = [];
    const result = await runAgent({
        prompt: 'choose a deploy order',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: {
            delta() {},
            toolStart() {},
            toolEnd() {},
            present: (card) => cards.push(card),
            notice() {},
            needsHelp: (payload) => payloads.push(payload),
            questions: (asked) => questions.push(...asked),
        },
        selfCheck: false,
        fetchImpl: scripted([call('h1', 'request_help', { question: 'Which branch should ship?' })], seen),
    });
    assert.deepEqual(result.questions, ['Which branch should ship?']);
    assert.equal(questions.length, 0, 'the host hook owns the question on the wire');
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].type, 'agent.needs_help');
    assert.equal(payloads[0].question, 'Which branch should ship?');
    assert.ok(cards.some((card) => card.key === 'needs-help'));
});

test('file writes are backed up and restore_files puts the previous content back', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'a.txt'), 'old');
    const snapshots = new EditSnapshots({ root });
    const tools = createTools({ root, snapshots });
    const emitted = collector();
    const result = await runAgent({
        prompt: 'change then undo',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        selfCheck: false,
        editSnapshots: snapshots,
        fetchImpl: scripted([
            call('w1', 'write_file', { path: 'a.txt', content: 'new' }),
            call('x1', 'restore_files', { paths: ['a.txt'] }),
            answer('done'),
        ]),
    });
    assert.equal(result.summary, 'done');
    assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'old');
    assert.deepEqual(result.editSnapshots.files.map((entry) => entry.path), ['a.txt']);
    assert.ok(emitted.cards.some((card) => card.key === 'edit-snapshots'));
});

test('a repeat command gets one short diff note about what changed', async () => {
    const root = await workspace();
    const tools = createTools({ root, snapshots: false });
    const emitted = collector();
    const seen = [];
    const result = await runAgent({
        prompt: 'run the command twice',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        selfCheck: false,
        fetchImpl: scripted([
            call('w1', 'write_file', { path: 'marker.txt', content: 'one' }),
            call('c1', 'run_command', { command: 'cat marker.txt' }),
            call('w2', 'write_file', { path: 'marker.txt', content: 'two' }),
            call('c2', 'run_command', { command: 'cat marker.txt' }),
            answer('done'),
        ], seen),
    });
    assert.equal(result.summary, 'done');
    assert.equal(result.outputDiffs.diffs.length, 1);
    const noted = seen.at(-1).messages.find((message) => message.role === 'tool' && /output diff vs the previous `cat marker.txt`/.test(String(message.content)));
    assert.ok(noted, 'the second run carries the diff note');
    assert.match(String(noted.content), /\+1 line, -1 line/);
    assert.ok(emitted.cards.some((card) => card.key === 'command-output-diff'));
});

test('a repeatedly failing provider continues on the configured fallback, switched once', async () => {
    const root = await workspace();
    const tools = createTools({ root, snapshots: false });
    const emitted = collector();
    const urls = [];
    const result = await runAgent({
        prompt: 'answer despite the provider outage',
        model: 'primary',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        selfCheck: false,
        maxRetries: 0,
        sleepImpl: async () => {},
        modelFallback: { enabled: true, fallbacks: [{ model: 'fallback', baseUrl: 'http://fallback/v1' }], maxSwitches: 1 },
        fetchImpl: async (url, init) => {
            urls.push(url);
            const body = JSON.parse(init.body);
            if (body.model === 'primary') return new Response('provider down', { status: 503 });
            return json(answer('done'));
        },
    });
    assert.equal(result.summary, 'done');
    assert.equal(result.modelFallback.switches.length, 1);
    assert.equal(result.modelFallback.switches[0].to, 'fallback');
    assert.ok(urls.includes('http://fallback/v1/chat/completions'));
    assert.ok(emitted.cards.some((card) => card.key === 'model-fallback'));
});
