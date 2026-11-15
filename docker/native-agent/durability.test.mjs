import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { Cassette, CassetteError } from './cassette.mjs';
import { CheckpointStore, buildCheckpoint, prepareResume } from './checkpoints.mjs';
import { PhaseBudget } from './lifecycle.mjs';
import { callToolWithPolicy } from './retry-policy.mjs';
import { SteeringQueue } from './steering.mjs';
import { progressNote, spanSources } from './context.mjs';
import { cacheFriendlyMessages, runAgent, stableDefinitions } from './agent-loop.mjs';
import { createTools } from './tools.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const toolCall = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const answer = (content, usage) => ({ choices: [{ message: { role: 'assistant', content } }], ...(usage ? { usage } : {}) });

const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});
async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-hardening-'));
    madeDirs.push(root);
    await writeFile(path.join(root, 'calc.py'), 'def add(a, b):\n    return a - b\n');
    for (let i = 0; i < 10; i++) await writeFile(path.join(root, `f${i}.txt`), `file ${i}\n${'line of text\n'.repeat(500)}`);
    return root;
}
const tempDir = async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'native-hardening-data-'));
    madeDirs.push(dir);
    return dir;
};
const sink = () => {
    const notices = [];
    const deltas = [];
    return { notices, deltas, emit: { delta: (text) => deltas.push(text), toolStart() {}, toolEnd() {}, notice: (notice) => notices.push(notice) } };
};
const scripted = (steps, seen = []) => async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const next = steps.shift();
    if (!next) throw new Error('no more scripted responses');
    return typeof next === 'function' ? next(body) : json(next);
};
const parse = (raw) => (typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : (raw ?? {}));
const fakeTools = (handlers) => ({
    definitions: Object.keys(handlers).map((name) => ({ type: 'function', function: { name, description: '', parameters: { type: 'object', properties: {} } } })),
    names: Object.keys(handlers),
    call: (name, raw) => handlers[name](parse(raw)),
});

test('checkpoint: the snapshot is written, survives a crash and resumes at the next step', async () => {
    const root = await workspace();
    const dir = await tempDir();
    const first = sink();
    await assert.rejects(runAgent({
        prompt: 'fix add with sk-secret-123', model: 'm', baseUrl: 'http://r/v1', apiKey: 'sk-secret-123', maxRetries: 0,
        tools: createTools({ root }), emit: first.emit, selfCheck: false, checkpointDir: dir,
        fetchImpl: scripted([toolCall('c1', 'read_file', { path: 'calc.py' }), () => { throw new Error('worker killed'); }]),
    }), /worker killed|Cannot reach/);
    const stored = await readFile(path.join(dir, 'latest.json'), 'utf8');
    assert.ok(!stored.includes('sk-secret-123'), 'the model key never reaches the checkpoint');
    const parsed = JSON.parse(stored);
    assert.equal(parsed.step, 1);
    assert.ok(parsed.toolResults.some((entry) => entry.id === 'c1'));

    const second = sink();
    const seen = [];
    const result = await runAgent({
        prompt: 'fix add', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: second.emit, selfCheck: false,
        checkpointDir: dir, resume: true, fetchImpl: scripted([answer('resumed')], seen),
    });
    assert.equal(result.summary, 'resumed');
    assert.ok(second.notices.some((notice) => notice.kind === 'resumed' && notice.step === 2));
    assert.ok(seen[0].messages.some((message) => message.role === 'tool' && message.content.includes('return a - b')));
    assert.equal(seen[0].messages[0].role, 'system');
});

test('checkpoint: a corrupt snapshot is refused, a dangling tool call is re-asked, secrets are redacted', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'latest.json'), '{"version":99}');
    assert.equal(await new CheckpointStore(dir).load(), null);
    assert.equal(prepareResume({ version: 1, step: 1, messages: [{ role: 'system', content: 's' }] }), null);

    const checkpoint = buildCheckpoint({
        step: 3,
        messages: [
            { role: 'system', content: 's' },
            { role: 'user', content: 'task' },
            { role: 'assistant', content: null, tool_calls: [{ id: 'x', function: { name: 'read_file', arguments: '{}' } }] },
        ],
    });
    const resumed = prepareResume(checkpoint);
    assert.equal(resumed.restart, true);
    assert.equal(resumed.messages.length, 2);

    const secretDir = await tempDir();
    await new CheckpointStore(secretDir, { secrets: ['sk-abc'] }).save({ ...buildCheckpoint({ step: 1, messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'use sk-abc' }] }), authorization: 'Bearer sk-abc' });
    const text = await readFile(path.join(secretDir, 'latest.json'), 'utf8');
    assert.ok(!text.includes('sk-abc'));
    assert.equal(JSON.parse(text).authorization, '[redacted]');
});

test('deterministic: records a frozen model/tool cassette and replays it; a changed prompt fails clearly', async () => {
    const root = await workspace();
    const other = await tempDir();
    const dir = await tempDir();
    const file = path.join(dir, 'cassette.json');
    const seen = [];
    const record = await Cassette.open(file, { mode: 'record', now: () => 0 });
    const first = await runAgent({
        prompt: 'read calc', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit,
        deterministic: true, seed: 7, cassette: record,
        fetchImpl: scripted([toolCall('c1', 'read_file', { path: 'calc.py' }), answer('read it')], seen),
    });
    assert.equal(first.summary, 'read it');
    assert.equal(seen[0].temperature, 0);
    assert.equal(seen[0].seed, 7);

    const replay = await Cassette.open(file, { mode: 'replay', now: () => 0 });
    const second = await runAgent({
        prompt: 'read calc', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root: other }), emit: sink().emit,
        deterministic: true, seed: 7, cassette: replay,
        fetchImpl: async () => { throw new Error('the network must not be used during replay'); },
    });
    assert.equal(second.summary, 'read it');

    const diverged = await Cassette.open(file, { mode: 'replay', now: () => 0 });
    await assert.rejects(runAgent({
        prompt: 'a different task', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit,
        deterministic: true, cassette: diverged, fetchImpl: async () => { throw new Error('no'); },
    }), (error) => error instanceof CassetteError && /cassette replay diverged/.test(error.message));
});

test('deterministic: parallel tool outputs are recorded and replayed in call order', async () => {
    const root = await workspace();
    const other = await tempDir();
    const dir = await tempDir();
    const file = path.join(dir, 'parallel.json');
    const responses = [
        { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
            { id: 'a', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'calc.py' }) } },
            { id: 'b', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'f0.txt' }) } },
        ] } }] },
        answer('both read'),
    ];
    const record = await Cassette.open(file, { mode: 'record' });
    await runAgent({ prompt: 'read two', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, deterministic: true, cassette: record, fetchImpl: scripted(responses) });

    const replay = await Cassette.open(file, { mode: 'replay' });
    const result = await runAgent({
        prompt: 'read two', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root: other }), emit: sink().emit,
        deterministic: true, cassette: replay, fetchImpl: async () => { throw new Error('fetch must not run during replay'); },
    });
    assert.equal(result.summary, 'both read');
});

test('deterministic: cassette values are redacted before they are written', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'secrets.json');
    const cassette = await Cassette.open(file, { mode: 'record', secrets: ['sk-live-123'] });
    await cassette.recordTool('run_command', { command: 'env' }, { ok: true, output: 'TOKEN=sk-live-123' });
    const text = await readFile(file, 'utf8');
    assert.ok(!text.includes('sk-live-123'));
    assert.ok(text.includes('[redacted]'));
});

test('retry policy: transient reads retry with backoff, writes are tried once, reads fall back', async () => {
    let readCalls = 0;
    const delays = [];
    const tools = fakeTools({
        read_file: () => { readCalls += 1; return { ok: false, output: 'ETIMEDOUT: socket timed out' }; },
        read_many_files: (args) => ({ ok: true, output: `fallback ${args.paths.join(',')}` }),
        write_file: () => ({ ok: false, output: 'ECONNRESET: socket hang up' }),
    });
    const read = await callToolWithPolicy(tools, 'read_file', JSON.stringify({ path: 'calc.py' }), { config: { attempts: 2, baseMs: 10 }, sleepImpl: async (ms) => delays.push(ms) });
    assert.equal(readCalls, 2);
    assert.equal(read.fallbackUsed, true);
    assert.equal(read.outcome.output, 'fallback calc.py');
    assert.deepEqual(delays, [10]);

    let writeCalls = 0;
    const one = await callToolWithPolicy(fakeTools({ write_file: () => { writeCalls += 1; return { ok: false, output: 'ECONNRESET' }; } }), 'write_file', '{}', { config: { attempts: 3 }, sleepImpl: async () => {} });
    assert.equal(writeCalls, 1);
    assert.equal(one.attempts, 1);
    assert.equal(one.fallbackUsed, false);
});

test('stop conditions: success contract, no progress, token budget and approval-required return structured reasons', async () => {
    const root = await workspace();
    const success = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, selfCheck: false,
        stop: { successContract: ({ changed }) => changed.length === 0 }, maxSteps: 5,
        fetchImpl: scripted([toolCall('c1', 'list_files', {}), answer('never reached')]),
    });
    assert.equal(success.stopped.reason, 'success');
    assert.match(success.summary, /Stopped early \(success\)/);

    const stagnant = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, selfCheck: false,
        stop: { noProgressLimit: 2 }, maxSteps: 10,
        fetchImpl: async () => json(toolCall('c', 'list_files', {})),
    });
    assert.equal(stagnant.stopped.reason, 'no_progress');

    const usageModel = async () => json({ ...toolCall('c', 'list_files', {}), usage: { total_tokens: 10 } });
    const tokens = await runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, selfCheck: false, stop: { tokenBudget: 5 }, maxSteps: 10, fetchImpl: usageModel });
    assert.equal(tokens.stopped.reason, 'budget');
    assert.match(tokens.stopped.detail, /token budget/);

    const approval = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: fakeTools({ ticket_create: () => ({ ok: false, output: 'needs_approval: this action needs a person' }) }), emit: sink().emit, selfCheck: false,
        stop: { approvalRequired: ({ needsApproval }) => needsApproval }, maxSteps: 5,
        fetchImpl: scripted([toolCall('c1', 'ticket_create', {})]),
    });
    assert.equal(approval.stopped.reason, 'approval_required');
});

test('adaptive budgets: a phase can exhaust a token limit and be extended once', () => {
    const budget = new PhaseBudget({ phases: [{ name: 'plan', steps: 10, tokens: 10 }, { name: 'implement', steps: 10 }], extensionSteps: 2 });
    assert.equal(budget.track({ step: 1, used: { total: 2 }, elapsedMs: 0 }).reason, null);
    const exhausted = budget.track({ step: 2, used: { total: 20 }, elapsedMs: 0 });
    assert.equal(exhausted.phase.name, 'plan');
    assert.equal(exhausted.reason, 'tokens');
    assert.equal(budget.extend('plan'), true);
    assert.equal(budget.extend('plan'), false, 'only one extension');
    assert.equal(budget.track({ step: 2, used: { total: 20 }, elapsedMs: 0 }).reason, null);
});

test('provenance: the summary note carries the tools and files of the compacted span', async () => {
    const span = [
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/a.ts' }) } }] },
        { role: 'tool', tool_call_id: 'c1', content: 'a'.repeat(400) },
    ];
    const sources = spanSources(span);
    assert.deepEqual(sources.tools, ['read_file']);
    assert.deepEqual(sources.references, ['src/a.ts']);
    const note = progressNote('summarised without citations', null, sources);
    assert.match(note, /Sources carried over/);
    assert.match(note, /read_file/);
    assert.match(note, /src\/a\.ts/);

    const root = await workspace();
    const seen = [];
    let reads = 0;
    const result = await runAgent({
        prompt: 'read everything', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit,
        selfCheck: false, contextBudgetTokens: 3000,
        fetchImpl: async (url, init) => {
            const body = JSON.parse(init.body);
            seen.push(body);
            if (!body.tools) return json(answer('a summary that forgot every path'));
            if (reads < 10) return json(toolCall(`c${reads}`, 'read_file', { path: `f${reads++}.txt` }));
            return json(answer('done'));
        },
    });
    assert.equal(result.summary, 'done');
    assert.ok(seen.at(-1).messages.some((message) => typeof message.content === 'string' && message.content.includes('Sources carried over') && message.content.includes('read_file') && message.content.includes('f0.txt')));
});

test('steering: an instruction queued during a step is injected before the next model call', async () => {
    const root = await workspace();
    const steering = new SteeringQueue();
    const seen = [];
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        if (seen.length === 1) {
            steering.push('Also update the README.', { source: 'ahp' });
            return json(toolCall('c1', 'list_files', {}));
        }
        return json(answer('done'));
    };
    await runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, selfCheck: false, steering, fetchImpl });
    const injected = seen[1].messages.filter((message) => message.role === 'user').at(-1).content;
    assert.match(injected, /^\[platform note: steering from ahp at step 2\] Also update the README\.$/);
});

test('steering: the queue file is read once per drain and bounded', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'steer.jsonl');
    await writeFile(file, 'first\nsecond\n');
    const queue = new SteeringQueue({ file });
    const first = await queue.drain();
    assert.deepEqual(first.map((item) => [item.text, item.source]), [['first', 'file'], ['second', 'file']]);
    assert.deepEqual(await queue.drain(), []);
    for (let i = 0; i < 200; i++) queue.push(`n${i}`);
    assert.ok(queue.items.length <= queue.max);
});

test('parallel tools: independent reads run together and return results in call order', async () => {
    let started = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tools = fakeTools({
        read_file: async (args) => {
            started += 1;
            if (started === 2) release();
            await Promise.race([gate, new Promise((_, reject) => setTimeout(() => reject(new Error('the two reads did not run in parallel')), 1000))]);
            return { ok: true, output: `content of ${args.path}` };
        },
    });
    const result = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools, emit: sink().emit, selfCheck: false,
        fetchImpl: scripted([
            { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
                { id: 'a', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } },
                { id: 'b', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'b.txt' }) } },
            ] } }] },
            answer('done'),
        ]),
    });
    assert.equal(result.summary, 'done');
    assert.equal(started, 2);
});

test('recovery: a stuck nudge asks for a plan, the plan is not the final answer, and attempts are bounded', async () => {
    const root = await workspace();
    const { notices, emit } = sink();
    const result = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit, selfCheck: false,
        recovery: { attempts: 1 }, maxSteps: 8,
        fetchImpl: scripted([
            toolCall('a', 'list_files', {}), toolCall('b', 'list_files', {}), toolCall('c', 'list_files', {}),
            answer('Plan: stop listing and verify calc.py.'), answer('final after plan'),
        ]),
    });
    assert.equal(result.summary, 'final after plan');
    assert.equal(notices.filter((notice) => notice.kind === 'loop_recovery').length, 1);
    assert.equal(notices.filter((notice) => notice.kind === 'recovery_plan').length, 1);
});

test('prefix/cache: tool order is stable and the optional cache breakpoint never reorders messages', () => {
    const definitions = [{ function: { name: 'z_tool' } }, { function: { name: 'a_tool' } }, { function: { name: 'm_tool' } }];
    assert.deepEqual(stableDefinitions(definitions).map((entry) => entry.function.name), ['a_tool', 'm_tool', 'z_tool']);
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'task' }];
    cacheFriendlyMessages(messages, true);
    assert.deepEqual(messages.map((message) => message.role), ['system', 'user']);
    assert.deepEqual(messages[0].cache_control, { type: 'ephemeral' });
});
