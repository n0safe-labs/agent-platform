import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { ModelApiError, checkArguments, parseRetryAfter, retryDelayMs, runAgent } from './agent-loop.mjs';
import { canonicalToolName } from './tool-styles.mjs';
import { createTools } from './tools.mjs';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const rawCall = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: args } }] } }] });
const toolCall = (id, name, args) => rawCall(id, name, JSON.stringify(args));
const answer = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });
const env = { PATH: process.env.PATH, HOME: tmpdir() };

const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});
async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-loop-'));
    madeDirs.push(root);
    for (let i = 0; i < 12; i++) await writeFile(path.join(root, `f${i}.txt`), `file ${i}\n${'line of text\n'.repeat(400)}`);
    await writeFile(path.join(root, 'calc.py'), 'def add(a, b):\n    return a - b\n');
    return root;
}

/** Scripted model: `steps` is a list of response bodies (or functions of the request body). Every request is recorded. */
function model(steps, seen = []) {
    return async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        const next = steps.shift();
        if (!next) throw new Error('no more scripted responses');
        const value = typeof next === 'function' ? next(body) : next;
        return value instanceof Response ? value : json(value);
    };
}

const collector = () => {
    const notices = [];
    return { notices, emit: { delta() {}, toolStart() {}, toolEnd() {}, notice: (n) => notices.push(n) } };
};
const base = { model: 'm', baseUrl: 'http://r/v1', sleepImpl: async () => {} };

const pairing = (messages) => {
    for (const [index, message] of messages.entries()) {
        if (message.role !== 'assistant' || !message.tool_calls) continue;
        const ids = message.tool_calls.map((call) => call.id);
        const results = messages.slice(index + 1, index + 1 + ids.length).map((m) => m.tool_call_id);
        assert.deepEqual(results, ids, 'every tool call keeps its result');
    }
};

test('compaction stubs the oldest tool results, keeps the last 8, the task and the pairing, and emits a notice', async () => {
    const root = await workspace();
    const { notices, emit } = collector();
    const seen = [];
    const reads = Array.from({ length: 12 }, (_, i) => toolCall(`c${i}`, 'read_file', { path: `f${i}.txt` }));
    await runAgent({ ...base, prompt: 'THE TASK', tools: createTools({ root, env }), emit, contextBudgetTokens: 14000, fetchImpl: model([...reads, answer('done')], seen) });
    const last = seen.at(-1).messages;
    pairing(last);
    const tools = last.filter((m) => m.role === 'tool');
    assert.match(tools[0].content, /^\[earlier output of read_file f0\.txt, \d+\.\dk chars: summarised away\]$/);
    assert.ok(tools.slice(-8).every((m) => !m.content.startsWith('[earlier output')), 'the last 8 are intact');
    assert.equal(last[1].content, 'THE TASK');
    const compacted = notices.filter((n) => n.kind === 'context_compacted');
    assert.ok(compacted.length >= 1 && compacted[0].stubbed >= 1 && compacted[0].tokensAfter < compacted[0].tokensBefore);
    assert.equal(compacted[0].summarised, false);
});

test('when stubs are not enough the oldest third is summarised by one tool-less call into a Progress so far note', async () => {
    const root = await workspace();
    const { notices, emit } = collector();
    const seen = [];
    const todo = toolCall('t0', 'todo_write', { todos: [{ content: 'fix add', status: 'in_progress' }] });
    const steps = [todo, ...Array.from({ length: 10 }, (_, i) => toolCall(`c${i}`, 'read_file', { path: `f${i}.txt` }))];
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        if (!body.tools) return json(answer('- Changed: nothing\n- Learned: files f0..f3 are boilerplate\n- Remaining: fix add'));
        const next = steps.shift();
        return json(next ?? answer('all done'));
    };
    await runAgent({ ...base, prompt: 'THE TASK', tools: createTools({ root, env }), emit, contextBudgetTokens: 2000, fetchImpl });
    const summaryCall = seen.find((b) => !b.tools);
    assert.ok(summaryCall, 'a tool-less summary request was made');
    assert.match(summaryCall.messages[0].content, /Progress so far/);
    const after = seen.filter((b) => b.tools).at(-1).messages;
    pairing(after);
    assert.equal(after[1].content, 'THE TASK');
    const note = after.find((m) => m.role === 'user' && m.content.includes('Progress so far'));
    assert.ok(note, 'the note replaced the oldest part');
    assert.match(note.content, /files f0\.\.f3 are boilerplate/);
    assert.match(note.content, /Current todo list[\s\S]*fix add/);
    assert.ok(notices.some((n) => n.kind === 'context_compacted' && n.summarised === true && /boilerplate/.test(n.summary)));
});

test('a failing summary call still shrinks the context with a mechanical digest', async () => {
    const root = await workspace();
    const { notices, emit } = collector();
    const steps = Array.from({ length: 10 }, (_, i) => toolCall(`c${i}`, 'read_file', { path: `f${i}.txt` }));
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        if (!body.tools) return new Response('nope', { status: 400 });
        return json(steps.shift() ?? answer('done'));
    };
    await runAgent({ ...base, prompt: 'T', tools: createTools({ root, env }), emit, contextBudgetTokens: 2000, maxRetries: 0, fetchImpl });
    assert.ok(notices.some((n) => n.summarised && /summary model was unavailable/.test(n.summary)));
});

test('rereading an unchanged file returns a one-line pointer to the earlier read; a changed file is returned in full', async () => {
    const root = await workspace();
    const seen = [];
    await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit: collector().emit, selfCheck: false,
        fetchImpl: model([
            toolCall('a', 'read_file', { path: 'calc.py' }),
            toolCall('b', 'read_file', { path: 'calc.py' }),
            toolCall('c', 'replace_in_file', { path: 'calc.py', old_text: 'a - b', new_text: 'a + b' }),
            toolCall('d', 'read_file', { path: 'calc.py' }),
            answer('ok'),
        ], seen),
    });
    const results = seen.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.content);
    assert.match(results[0], /return a - b/);
    assert.match(results[1], /^\[unchanged since your last read at step 1 \(\d+ chars, same content\)/);
    assert.match(results[3], /return a \+ b/);
});

test('the same call 3 times, and the same error 3 times, produce a one-line nudge and an event', async () => {
    const root = await workspace();
    const { notices, emit } = collector();
    const seen = [];
    await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit,
        fetchImpl: model([
            toolCall('a', 'list_files', {}), toolCall('b', 'list_files', {}), toolCall('c', 'list_files', {}),
            toolCall('d', 'read_file', { path: 'nope1' }), toolCall('e', 'read_file', { path: 'nope2' }), toolCall('f', 'read_file', { path: 'nope3' }),
            answer('ok'),
        ], seen),
    });
    assert.deepEqual(notices.filter((n) => n.kind === 'repeated_call' || n.kind === 'repeated_error').map((n) => n.kind), ['repeated_call', 'repeated_error']);
    const fourth = seen[3].messages.filter((m) => m.role === 'user').at(-1).content;
    assert.match(fourth, /^\[platform note\] You have made the same list_files call 3 times/);
    assert.equal(fourth.split('\n').length, 1);
});

test('step budget: remaining steps every 10, wrap up at 80%, final answer on the last two, no tools on the very last', async () => {
    const root = await workspace();
    const { notices, emit } = collector();
    const seen = [];
    let n = 0;
    const result = await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit, maxSteps: 30,
        fetchImpl: async (url, init) => {
            const body = JSON.parse(init.body);
            seen.push(body);
            return json(body.tools ? toolCall(`c${n}`, 'find_files', { pattern: `p${n++}` }) : answer('Stopped here.'));
        },
    });
    const kinds = notices.map((x) => [x.kind, x.step]);
    assert.deepEqual(kinds, [['budget_remaining', 10], ['budget_remaining', 20], ['budget_wrap_up', 24], ['final_steps', 29]]);
    assert.match(notices[0].text, /21 steps remain/);
    assert.equal(seen.at(-1).tools, undefined);
    assert.equal(result.budgetExhausted, true);
    const penultimate = seen.at(-2).messages.filter((m) => m.role === 'user').at(-1).content;
    assert.match(penultimate, /final answer/);
});

test('self-check: files changed and nothing run gives ONE reminder per run; running something or AGENT_SELF_CHECK=0 skips it', async () => {
    const edit = toolCall('e', 'replace_in_file', { path: 'calc.py', old_text: 'a - b', new_text: 'a + b' });
    // reminder, then the model answers anyway: accepted, and no second reminder
    let root = await workspace();
    let { notices, emit } = collector();
    let seen = [];
    let result = await runAgent({ ...base, prompt: 'x', tools: createTools({ root, env }), emit, fetchImpl: model([edit, answer('first answer'), answer('second answer')], seen) });
    assert.equal(result.summary, 'second answer');
    assert.equal(seen.length, 3);
    assert.match(seen[2].messages.at(-1).content, /You changed 1 file and ran nothing: run the project's tests/);
    assert.deepEqual(notices.map((n) => n.kind), ['self_check']);
    // a command ran: no reminder
    root = await workspace();
    ({ notices, emit } = collector());
    seen = [];
    result = await runAgent({ ...base, prompt: 'x', tools: createTools({ root, env }), emit, fetchImpl: model([edit, toolCall('r', 'run_command', { command: 'true' }), answer('done')], seen) });
    assert.equal(seen.length, 3);
    assert.equal(notices.length, 0);
    // disabled
    root = await workspace();
    seen = [];
    await runAgent({ ...base, prompt: 'x', selfCheck: false, tools: createTools({ root, env }), emit: collector().emit, fetchImpl: model([edit, answer('done')], seen) });
    assert.equal(seen.length, 2);
    // nothing changed: no reminder
    seen = [];
    await runAgent({ ...base, prompt: 'x', tools: createTools({ root, env }), emit: collector().emit, fetchImpl: model([answer('just reading')], seen) });
    assert.equal(seen.length, 1);
});

test('the final answer gets a labelled, platform-written Changed files list only when files changed', async () => {
    const root = await workspace();
    const { emit } = collector();
    const shown = [];
    const result = await runAgent({
        ...base, prompt: 'x', selfCheck: false, tools: createTools({ root, env }), emit: { ...emit, delta: (t) => shown.push(t) },
        changedFiles: async () => [{ status: 'M', path: 'src/a.ts' }, { status: '??', path: 'new.txt' }],
        fetchImpl: model([answer('Done.')]),
    });
    assert.match(result.summary, /^Done\.\n\n---\n\*\*Changed files\*\* \(generated by the platform from `git status`, not written by the model\):\n- `M` src\/a\.ts\n- `\?\?` new\.txt$/);
    assert.equal(shown[0], result.summary);
    const clean = await runAgent({ ...base, prompt: 'x', tools: createTools({ root, env }), emit, changedFiles: async () => [], fetchImpl: model([answer('Nothing to do.')]) });
    assert.equal(clean.summary, 'Nothing to do.');
    const broken = await runAgent({ ...base, prompt: 'x', tools: createTools({ root, env }), emit, changedFiles: async () => { throw new Error('git missing'); }, fetchImpl: model([answer('Still fine.')]) });
    assert.equal(broken.summary, 'Still fine.');
});

test('retry delays: exponential with jitter, Retry-After honoured (seconds or date) and capped', () => {
    assert.equal(retryDelayMs(0, undefined, () => 0), 250);
    assert.equal(retryDelayMs(0, undefined, () => 1), 500);
    assert.equal(retryDelayMs(10, undefined, () => 1), 8000);
    assert.equal(retryDelayMs(0, 7000, () => 0), 7000);
    assert.equal(retryDelayMs(0, 600_000, () => 0), 60_000);
    assert.equal(parseRetryAfter('3'), 3000);
    assert.equal(parseRetryAfter('Wed, 21 Oct 2015 07:28:05 GMT', Date.parse('Wed, 21 Oct 2015 07:28:00 GMT')), 5000);
    assert.equal(parseRetryAfter('soon'), undefined);
    assert.equal(parseRetryAfter(null), undefined);
});

test('a 429 with Retry-After and a network reset are retried with the computed delay; a 400 is not', async () => {
    const root = await workspace();
    const delays = [];
    let calls = 0;
    const result = await runAgent({
        ...base, sleepImpl: async (ms) => { delays.push(ms); }, prompt: 'x', tools: createTools({ root, env }), emit: collector().emit,
        fetchImpl: async () => {
            calls += 1;
            if (calls === 1) return new Response('slow down', { status: 429, headers: { 'retry-after': '5' } });
            if (calls === 2) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
            return json(answer('fine'));
        },
    });
    assert.equal(result.summary, 'fine');
    assert.equal(calls, 3);
    assert.equal(delays[0], 5000);
    assert.ok(delays[1] >= 500 && delays[1] <= 1000);
    let bad = 0;
    await assert.rejects(runAgent({ ...base, prompt: 'x', tools: createTools({ root, env }), emit: collector().emit, fetchImpl: async () => { bad += 1; return new Response('bad request', { status: 400 }); } }), ModelApiError);
    assert.equal(bad, 1);
    let exhausted = 0;
    await assert.rejects(runAgent({ ...base, maxRetries: 2, prompt: 'x', tools: createTools({ root, env }), emit: collector().emit, fetchImpl: async () => { exhausted += 1; return new Response('down', { status: 502 }); } }), /502/);
    assert.equal(exhausted, 3);
});

test('malformed tool-call JSON becomes an error result the model can fix, for any tool, and the run goes on', async () => {
    const root = await workspace();
    const seen = [];
    const ends = [];
    const result = await runAgent({
        ...base, prompt: 'x', tools: createTools({ root, env }), emit: { ...collector().emit, toolEnd: (id, ok, out) => ends.push([ok, out]) },
        fetchImpl: model([rawCall('a', 'write_file', '{"path": "x.txt", "content": "unfinished'), rawCall('b', 'request_information', '[1,2]'), toolCall('c', 'read_file', { path: 'calc.py' }), answer('recovered')], seen),
    });
    assert.equal(result.summary, 'recovered');
    assert.equal(ends[0][0], false);
    assert.match(ends[0][1], /arguments of write_file are not valid JSON/);
    assert.match(ends[1][1], /must be a JSON object/);
    assert.match(seen[1].messages.at(-1).content, /^ERROR: the arguments of write_file/);
    assert.equal(ends[2][0], true);
    assert.deepEqual(checkArguments(''), { args: {} });
    assert.deepEqual(checkArguments({ a: 1 }).args, { a: 1 });
});

test('canonicalToolName maps every style spelling back to the platform name', () => {
    assert.equal(canonicalToolName('Bash'), 'run_command');
    assert.equal(canonicalToolName('run_in_terminal'), 'run_command');
    assert.equal(canonicalToolName('Edit'), 'replace_in_file');
    assert.equal(canonicalToolName('todowrite'), 'todo_write');
    assert.equal(canonicalToolName('apply_edits'), 'apply_edits');
});
