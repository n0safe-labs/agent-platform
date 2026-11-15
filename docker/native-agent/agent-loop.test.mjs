import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { ModelApiError, generationBody, readModelSettings, buildAccessRequest, buildAsk, buildCapabilityRequest, buildContextRequest, normalizeEnvironment, hasPresentation, chooseReflection, compact, normalizeUsage, parseModelResponse, runAgent } from './agent-loop.mjs';
import { confine, createTools } from './tools.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const toolCall = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const answer = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });


// Every temporary folder a test makes is removed when the file's tests finish (they used to pile up in the temp directory).
const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});

async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-agent-'));
    madeDirs.push(root);
    await writeFile(path.join(root, 'calc.py'), 'def add(a, b):\n    return a - b\n');
    await mkdir(path.join(root, '.git'));
    await mkdir(path.join(root, '.scope'));
    return root;
}

function scripted(responses, seen = []) {
    return async (url, init) => {
        seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        const next = responses.shift();
        if (!next) throw new Error('no more scripted responses');
        return typeof next === 'function' ? next() : json(next);
    };
}

const sink = () => {
    const events = [];
    return { events, emit: { delta: (t) => events.push(['delta', t]), toolStart: (id, n) => events.push(['start', n]), toolEnd: (id, ok) => events.push(['end', ok]) } };
};

const wireSink = () => {
    const events = [];
    return {
        events,
        emit: {
            delta: (text) => events.push(['delta', text]),
            reasoning: (text) => events.push(['reasoning', text]),
            toolStart: (id, name, input) => events.push(['start', name, input]),
            toolEnd: (id, ok, output) => events.push(['end', ok, output]),
        },
    };
};

const thinking = (content, reasoning) => ({ choices: [{ message: { role: 'assistant', content, reasoning_content: reasoning } }] });

test('a full tool loop edits the file and returns the final answer', async () => {
    const root = await workspace();
    const { events, emit } = sink();
    const seen = [];
    const result = await runAgent({
        prompt: 'fix add',
        selfCheck: false,
        model: 'combo-1',
        baseUrl: 'http://router/v1/',
        apiKey: 'sk-secret',
        tools: createTools({ root }),
        emit,
        fetchImpl: scripted([
            toolCall('c1', 'read_file', { path: 'calc.py' }),
            toolCall('c2', 'replace_in_file', { path: 'calc.py', old_text: 'a - b', new_text: 'a + b' }),
            answer('Fixed add().'),
        ], seen),
    });
    assert.equal(result.summary, 'Fixed add().');
    assert.equal(await readFile(path.join(root, 'calc.py'), 'utf8'), 'def add(a, b):\n    return a + b\n');
    assert.deepEqual(events.map((e) => e[0]), ['start', 'end', 'start', 'end', 'delta']);
    assert.equal(seen[0].url, 'http://router/v1/chat/completions');
    assert.equal(seen[0].headers.authorization, 'Bearer sk-secret');
    assert.equal(seen[0].body.model, 'combo-1');
    assert.ok(seen[0].body.tools.length >= 5);
    // The tool result reached the model on the next request.
    assert.ok(seen[1].body.messages.some((m) => m.role === 'tool' && m.content.includes('return a - b')));
});

test('sends no authorization header without a key', async () => {
    const root = await workspace();
    const seen = [];
    await runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, fetchImpl: scripted([answer('ok')], seen) });
    assert.equal(seen[0].headers.authorization, undefined);
});

test('a failing tool is reported to the model, not thrown', async () => {
    const root = await workspace();
    const seen = [];
    await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit,
        fetchImpl: scripted([toolCall('c1', 'read_file', { path: 'missing.txt' }), answer('gave up')], seen),
    });
    assert.ok(seen[1].body.messages.at(-1).content.startsWith('ERROR:'));
});

test('stops after the step limit', async () => {
    const root = await workspace();
    const loop = () => json(toolCall('c', 'list_files', {}));
    await assert.rejects(
        runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, maxSteps: 3, fetchImpl: async () => loop() }),
        /all 3 steps/,
    );
});

test('a 401 is permanent and never leaks the key', async () => {
    const root = await workspace();
    let calls = 0;
    await assert.rejects(
        runAgent({
            prompt: 'x', model: 'm', baseUrl: 'http://r/v1', apiKey: 'sk-secret-123', tools: createTools({ root }), emit: sink().emit,
            fetchImpl: async () => { calls++; return new Response('bad key sk-secret-123', { status: 401 }); },
        }),
        (error) => error instanceof ModelApiError && /401/.test(error.message) && !error.message.includes('sk-secret-123'),
    );
    assert.equal(calls, 1);
});

test('an unavailable model names the model and says where to change it, and is not retried', async () => {
    const root = await workspace();
    let calls = 0;
    await assert.rejects(
        runAgent({
            prompt: 'x', model: 'free', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit,
            fetchImpl: async () => { calls++; return new Response(JSON.stringify({ error: { message: 'Upstream request failed: Model is unavailable.' } }), { status: 400 }); },
        }),
        (error) => error instanceof ModelApiError && /model "free"/.test(error.message) && /pick a different model in Policies/.test(error.message),
    );
    assert.equal(calls, 1);
});

test('a reply framed as event-stream, or with a trailing document, is still read', () => {
    const first = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'first' } }] });
    const second = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'second' } }] });
    assert.equal(parseModelResponse(`data: ${first}\n\n`).choices[0].message.content, 'first');
    assert.equal(parseModelResponse(`${first}\n${second}`).choices[0].message.content, 'second');
    assert.equal(parseModelResponse(`${second}\n{"usage":{"total_tokens":3}}`).choices[0].message.content, 'second');
    assert.throws(() => parseModelResponse('not json'), ModelApiError);
});

test('a transient 503 is retried', async () => {
    const root = await workspace();
    let calls = 0;
    const result = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit,
        fetchImpl: async () => (++calls === 1 ? new Response('busy', { status: 503 }) : json(answer('done'))),
    });
    assert.equal(result.summary, 'done');
    assert.equal(calls, 2);
});

test('compact drops old tool output first and keeps the newest', () => {
    const messages = [{ role: 'system', content: 's' }];
    for (let i = 0; i < 20; i++) messages.push({ role: 'tool', content: 'x'.repeat(1000) });
    compact(messages, 5000, 3);
    assert.ok(messages.slice(-3).every((m) => m.content.length === 1000));
    assert.match(messages[1].content, /omitted/);
});

test('file tools cannot leave the workspace, enter .git or write .scope', async () => {
    const root = await workspace();
    await symlink('/etc', path.join(root, 'etc-link'));
    await assert.rejects(confine(root, '../outside'), /outside/);
    await assert.rejects(confine(root, '/etc/passwd'), /outside/);
    await assert.rejects(confine(root, 'etc-link/passwd'), /outside/);
    await assert.rejects(confine(root, '.git/config'), /\.git/);
    await assert.rejects(confine(root, '.scope/other/x.txt', { write: true }), /read-only/);
    assert.ok((await confine(root, '.scope/other/x.txt')).resolved.endsWith('x.txt'));
    const tools = createTools({ root });
    assert.equal((await tools.call('write_file', JSON.stringify({ path: '../escape.txt', content: 'x' }))).ok, false);
    assert.equal((await tools.call('write_file', JSON.stringify({ path: 'new/dir/file.txt', content: 'hi' }))).ok, true);
    assert.equal(await readFile(path.join(root, 'new/dir/file.txt'), 'utf8'), 'hi');
});

test('replace_in_file refuses ambiguous or missing matches', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'dup.txt'), 'a a');
    const tools = createTools({ root });
    assert.match((await tools.call('replace_in_file', { path: 'dup.txt', old_text: 'a', new_text: 'b' })).output, /2 places/);
    assert.match((await tools.call('replace_in_file', { path: 'dup.txt', old_text: 'zzz', new_text: 'b' })).output, /not found/);
});

test('run_command runs in the workspace with a scrubbed environment', async () => {
    const root = await workspace();
    const tools = createTools({ root, env: { PATH: process.env.PATH, HOME: '/tmp' } });
    process.env.AGENT_MODEL_API_KEY_TEST = 'leak-me';
    const out = await tools.call('run_command', { command: 'pwd; echo "key=[$AGENT_MODEL_API_KEY_TEST]"; cat calc.py | head -1' });
    assert.equal(out.ok, true);
    assert.match(out.output, /exit code 0/);
    assert.match(out.output, /key=\[\]/);
    assert.match(out.output, /def add/);
    const slow = await tools.call('run_command', { command: 'sleep 5', timeout_seconds: 1 });
    assert.match(slow.output, /timed out/);
});

test('unknown tools and bad arguments are survivable', async () => {
    const tools = createTools({ root: await workspace() });
    assert.equal((await tools.call('rm_rf', '{}')).ok, false);
    assert.equal((await tools.call('read_file', '{not json')).ok, false);
});

test('reasoning is streamed once per step, clipped in brief mode', async () => {
    const root = await workspace();
    const { events, emit } = wireSink();
    await runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit, fetchImpl: scripted([thinking('done', 'r'.repeat(2000))]) });
    const shown = events.filter(([kind]) => kind === 'reasoning').map(([, text]) => text);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].length, 801);
    assert.ok(shown[0].endsWith('…'));
});

test('reflection off emits no reasoning; full passes up to 4000 characters', async () => {
    const root = await workspace();
    const off = wireSink();
    await runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: off.emit, reflection: 'off', fetchImpl: scripted([thinking('done', 'r'.repeat(200))]) });
    assert.equal(off.events.filter(([kind]) => kind === 'reasoning').length, 0);

    const full = wireSink();
    const reply = { choices: [{ message: { role: 'assistant', content: 'done', reasoning: 'q'.repeat(5000) } }] };
    await runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: full.emit, reflection: 'full', fetchImpl: scripted([reply]) });
    const shown = full.events.filter(([kind]) => kind === 'reasoning').map(([, text]) => text);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].length, 4000);
});

test('a tool call emits its input and output', async () => {
    const root = await workspace();
    const { events, emit } = wireSink();
    await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit,
        fetchImpl: scripted([toolCall('c1', 'read_file', { path: 'calc.py' }), answer('done')]),
    });
    const start = events.find(([kind]) => kind === 'start');
    const end = events.find(([kind]) => kind === 'end');
    assert.equal(start[1], 'read_file');
    assert.match(start[2], /calc\.py/);
    assert.equal(end[1], true);
    assert.match(end[2], /return a - b/);
});

test('oversized tool input and output are truncated with an ellipsis', async () => {
    const root = await workspace();
    const { events, emit } = wireSink();
    await runAgent({
        prompt: 'x', model: 'm', selfCheck: false, baseUrl: 'http://r/v1', tools: createTools({ root }), emit,
        fetchImpl: scripted([
            toolCall('c1', 'write_file', { path: 'big.txt', content: 'z'.repeat(5000) }),
            toolCall('c2', 'read_file', { path: 'big.txt' }),
            answer('done'),
        ]),
    });
    const starts = events.filter(([kind]) => kind === 'start');
    const ends = events.filter(([kind]) => kind === 'end');
    assert.equal(starts[0][2].length, 2001);
    assert.ok(starts[0][2].endsWith('…'));
    assert.equal(ends[1][2].length, 4001);
    assert.ok(ends[1][2].endsWith('…'));
});

test('chooseReflection reads one word and falls back to brief', async () => {
    const ask = (content) => async () => json(answer(content));
    const options = { prompt: 'fix the bug', model: 'm', baseUrl: 'http://r/v1' };
    assert.equal(await chooseReflection({ ...options, fetchImpl: ask('OFF') }), 'off');
    assert.equal(await chooseReflection({ ...options, fetchImpl: ask(' brief ') }), 'brief');
    assert.equal(await chooseReflection({ ...options, fetchImpl: ask('Full') }), 'full');
    assert.equal(await chooseReflection({ ...options, fetchImpl: ask('maybe later') }), 'brief');
    assert.equal(await chooseReflection({ ...options, fetchImpl: async () => new Response('not json') }), 'brief');
    assert.equal(await chooseReflection({ ...options, fetchImpl: async () => { throw new Error('offline'); } }), 'brief');

    let body;
    await chooseReflection({ ...options, prompt: 'p'.repeat(5000), fetchImpl: async (url, init) => { body = JSON.parse(init.body); return json(answer('brief')); } });
    assert.equal(body.max_tokens, 4);
    assert.equal(body.temperature, 0);
    assert.equal(body.tools, undefined);
    assert.equal(body.messages[1].content.length, 2000);
});

test('the model key never reaches emitted reasoning or tool payloads', async () => {
    const root = await workspace();
    const { events, emit } = wireSink();
    const leaky = {
        choices: [{
            message: {
                role: 'assistant',
                content: null,
                reasoning_content: 'pondering sk-hidden carefully',
                tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'sk-hidden/token.txt' }) } }],
            },
        }],
    };
    await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', apiKey: 'sk-hidden', tools: createTools({ root }), emit,
        reflection: 'full', fetchImpl: scripted([leaky, answer('done')]),
    });
    const text = events.map(([, ...rest]) => rest.map(String).join(' ')).join(' ');
    assert.ok(text.includes('[redacted]'));
    assert.ok(!text.includes('sk-hidden'));
});

test('request_information stops the loop and emits normalized questions', async () => {
    const root = await workspace();
    const { events, emit } = wireSink();
    const asked = [];
    const seen = [];
    const result = await runAgent({
        prompt: 'add a feature', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }),
        emit: { ...emit, questions: (questions) => asked.push(questions) },
        fetchImpl: scripted([
            toolCall('c1', 'request_information', {
                questions: ['  Which file?  ', '', '   ', 'Which branch?', ...Array.from({ length: 5 }, (_, i) => `q${i} ${'x'.repeat(600)}`)],
            }),
        ], seen),
    });
    assert.equal(result.summary, '');
    assert.equal(result.steps, 1);
    assert.equal(result.questions.length, 5);
    assert.deepEqual(result.questions.slice(0, 2), ['Which file?', 'Which branch?']);
    assert.equal(result.questions[2].length, 500);
    assert.deepEqual(asked, [result.questions]);
    assert.equal(seen.length, 1, 'the loop must not ask the model again');
    assert.equal(events.filter(([kind]) => kind === 'delta').length, 0);
    assert.equal(events.filter(([kind]) => kind === 'end').at(-1)[1], true);
    assert.ok(seen[0].body.tools.some((tool) => tool.function.name === 'request_information'));
});

test('request_information without usable questions is a normal tool error', async () => {
    const root = await workspace();
    const seen = [];
    const result = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: wireSink().emit,
        fetchImpl: scripted([toolCall('c1', 'request_information', { questions: [' ', ''] }), answer('done anyway')], seen),
    });
    assert.equal(result.summary, 'done anyway');
    assert.equal(result.questions, undefined);
    assert.ok(seen[1].body.messages.at(-1).content.startsWith('ERROR:'));
    assert.equal(seen[1].body.messages.at(-1).role, 'tool');
});

test('reports cumulative token usage after every model call, whatever the provider calls the fields', async () => {
    const root = await workspace();
    const tools = createTools(root);
    const usages = [];
    const first = { ...toolCall('c1', 'list_files', {}), usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } };
    const second = { ...answer('done'), usage: { input_tokens: 150, output_tokens: 20 } };
    const { emit } = sink();
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools, emit: { ...emit, usage: (u) => usages.push(u) }, fetchImpl: scripted([first, second]) });
    assert.deepEqual(usages, [
        { prompt: 100, completion: 10, total: 110, requests: 1 },
        { prompt: 250, completion: 30, total: 280, requests: 2 },
    ]);
});

test('a provider that reports no usage simply reports none', async () => {
    const usages = [];
    const { emit } = sink();
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(await workspace()), emit: { ...emit, usage: (u) => usages.push(u) }, fetchImpl: scripted([answer('done')]) });
    assert.deepEqual(usages, []);
    assert.equal(normalizeUsage(undefined), null);
    assert.equal(normalizeUsage({ total_tokens: 'lots' }), null);
});

test('request_information: plain strings stay a simple list, objects and steps become a guided form passed on as written', () => {
    assert.deepEqual(buildAsk({ questions: ['  Which Redis?  ', '', 7] }), { questions: ['Which Redis?'], form: null });
    const objects = buildAsk({ title: 'T', questions: [{ type: 'single', label: 'Mode', options: ['a', 'b'] }, 'Free text'] });
    assert.deepEqual(objects.questions, ['Mode', 'Free text']);
    assert.equal(objects.form.title, 'T');
    assert.equal(objects.form.questions.length, 2);
    const steps = buildAsk({ steps: [{ title: 'One', questions: [{ label: 'A' }] }, { questions: [{ label: 'B' }, { label: 'C' }] }] });
    assert.deepEqual(steps.questions, ['A', 'B', 'C']);
    assert.equal(steps.form.steps.length, 2);
    assert.deepEqual(buildAsk({}), { questions: [], form: null });
    assert.deepEqual(buildAsk({ steps: [{ questions: [{ type: 'info' }] }] }), { questions: [], form: null });
});

test('a form asked through the tool ends the turn on its labels and carries the form to the host', async () => {
    const root = await workspace();
    const asked = [];
    const { emit } = sink();
    const result = await runAgent({
        prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root),
        emit: { ...emit, questions: (questions, form) => asked.push({ questions, form }) },
        fetchImpl: scripted([toolCall('c1', 'request_information', { title: 'Migration', questions: [{ type: 'confirm', label: 'Proceed?' }] })]),
    });
    assert.deepEqual(result.questions, ['Proceed?']);
    assert.equal(asked[0].form.title, 'Migration');
});

test('request_access builds the explanation plus the one block the controller parses, dropping invalid entries', () => {
    const { count, summary } = buildAccessRequest({
        requests: [
            { repository: 'acme/admin-api', access: 'write', reason: 'The ticket is about the admin API' },
            { repository: 'ACME/admin-api', access: 'read', reason: 'duplicate' },
            { repository: '../etc', access: 'read', reason: 'path trick' },
            { repository: 'grp/sub/proj', platform: 'gitlab', access: 'nonsense', reason: '' },
        ],
    });
    assert.equal(count, 2);
    assert.match(summary, /acme\/admin-api` \(write\): The ticket is about the admin API/);
    const block = /```agent-access\n(.*)\n```/s.exec(summary)[1];
    assert.deepEqual(JSON.parse(block).requests, [
        { repository: 'acme/admin-api', access: 'write', reason: 'The ticket is about the admin API' },
        { repository: 'grp/sub/proj', platform: 'gitlab', access: 'read', reason: '' },
    ]);
    assert.deepEqual(buildAccessRequest({}), { count: 0, summary: '' });
    assert.equal(buildAccessRequest({ repository: 'acme/x', access: 'read', reason: 'r' }).count, 1);
});

test('the request_access tool is only offered when allowed, and ends the turn on the block', async () => {
    const root = await workspace();
    const seen = [];
    const { emit, events } = sink();
    const ask = toolCall('c1', 'request_access', { requests: [{ repository: 'acme/admin-api', access: 'write', reason: 'the API lives there' }] });
    const result = await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit, canRequestAccess: true, fetchImpl: scripted([ask], seen) });
    assert.ok(seen[0].body.tools.some((tool) => tool.function.name === 'request_access'));
    assert.match(result.summary, /```agent-access/);
    assert.ok(events.some(([kind, text]) => kind === 'delta' && /agent-access/.test(text)));

    const off = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: sink().emit, fetchImpl: scripted([answer('done')], off) });
    assert.ok(!off[0].body.tools.some((tool) => tool.function.name === 'request_access'));
});

test('request_context builds the explanation plus the block the controller parses, dropping what is invalid', () => {
    const { count, summary } = buildContextRequest({
        requests: [
            { kind: 'ticket', ref: 'jira:PORTAL-12', reason: 'the ticket refers to it' },
            { kind: 'ticket', ref: 'jira:PORTAL-12' },
            { kind: 'ticket' },
            { kind: 'secrets' },
            { kind: 'parent' },
        ],
    });
    assert.equal(count, 2);
    const block = /```agent-context\n(.*)\n```/s.exec(summary)[1];
    assert.deepEqual(JSON.parse(block).requests, [
        { kind: 'ticket', ref: 'jira:PORTAL-12', reason: 'the ticket refers to it' },
        { kind: 'parent', reason: '' },
    ]);
    assert.deepEqual(buildContextRequest({}), { count: 0, summary: '' });
});

test('request_context is only offered when the controller can answer it, and ends the turn on the block', async () => {
    const root = await workspace();
    const seen = [];
    const ask = toolCall('c1', 'request_context', { requests: [{ kind: 'parent', reason: 'the epic explains the goal' }] });
    const result = await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: sink().emit, canRequestContext: true, fetchImpl: scripted([ask], seen) });
    assert.ok(seen[0].body.tools.some((tool) => tool.function.name === 'request_context'));
    assert.match(result.summary, /```agent-context/);

    const off = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: sink().emit, fetchImpl: scripted([answer('done')], off) });
    assert.ok(!off[0].body.tools.some((tool) => tool.function.name === 'request_context'));
});

test('autonomous runs are never offered the question tool, and a call to it is refused with a nudge to decide', async () => {
    const root = await workspace();
    const seen = [];
    const ask = toolCall('c1', 'request_information', { questions: ['Which one?'] });
    const events = [];
    const emit = { delta() {}, toolStart() {}, toolEnd: (id, ok, output) => events.push([ok, output]) };
    const result = await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit, autonomous: true, fetchImpl: scripted([ask, answer('I assumed the first one.')], seen) });
    assert.ok(!seen[0].body.tools.some((tool) => tool.function.name === 'request_information'));
    assert.equal(events[0][0], false);
    assert.match(events[0][1], /nobody can answer/);
    assert.equal(result.summary, 'I assumed the first one.');
    assert.equal(result.questions, undefined);
});

test('present shows a card without ending the turn, and is refused when empty', async () => {
    const root = await workspace();
    const cards = [];
    const emit = { delta() {}, toolStart() {}, toolEnd() {}, present: (card) => cards.push(card) };
    const seen = [];
    const result = await runAgent({
        prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit,
        fetchImpl: scripted([toolCall('c1', 'present', {}), toolCall('c2', 'present', { title: 'Plan', checklist: [{ text: 'step', done: true }] }), answer('done')], seen),
    });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].title, 'Plan');
    assert.equal(result.summary, 'done');
    assert.ok(seen[0].body.tools.some((tool) => tool.function.name === 'present'));
    assert.equal(hasPresentation({}), false);
    assert.equal(hasPresentation({ body: 'x' }), true);

    // Without a way to show it, the tool is not offered.
    const off = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: { delta() {}, toolStart() {}, toolEnd() {} }, fetchImpl: scripted([answer('done')], off) });
    assert.ok(!off[0].body.tools.some((tool) => tool.function.name === 'present'));
});

test('the last step is a wrap-up without tools: the run ends with a summary of where it stopped', async () => {
    const root = await workspace();
    const seen = [];
    const loop = toolCall('c', 'list_files', {});
    const result = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, maxSteps: 3,
        fetchImpl: scripted([loop, loop, answer('Edited two files; the tests still fail.')], seen),
    });
    assert.equal(seen.length, 3);
    assert.ok(seen[0].body.tools, 'tools are offered on the early steps');
    assert.equal(seen[2].body.tools, undefined, 'no tools on the wrap-up step');
    assert.match(seen[2].body.messages.at(-1).content, /out of steps/);
    assert.equal(result.budgetExhausted, true);
    assert.match(result.summary, /Ran out of its step budget \(3 steps\)/);
    assert.match(result.summary, /tests still fail/);
});

test('a model that ignores the wrap-up and asks for tools again still ends the run with the step-limit error', async () => {
    const root = await workspace();
    const loop = () => json(toolCall('c', 'list_files', {}));
    await assert.rejects(runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, maxSteps: 2, fetchImpl: async () => loop() }), /all 2 steps/);
});

test('model settings come from the environment, clamped, and are absent when not set', () => {
    assert.deepEqual(readModelSettings({}), { requestTimeoutMs: undefined, maxRetries: undefined, generation: {} });
    const set = readModelSettings({ AGENT_REQUEST_TIMEOUT_SECONDS: '90', AGENT_MODEL_RETRIES: '2', AGENT_TEMPERATURE: '0.3', AGENT_MAX_OUTPUT_TOKENS: '4096', AGENT_REASONING_EFFORT: 'high' });
    assert.deepEqual(set, { requestTimeoutMs: 90_000, maxRetries: 2, generation: { temperature: 0.3, maxTokens: 4096, reasoningEffort: 'high' } });
    const wild = readModelSettings({ AGENT_REQUEST_TIMEOUT_SECONDS: '99999', AGENT_MODEL_RETRIES: '-4', AGENT_TEMPERATURE: '9', AGENT_MAX_OUTPUT_TOKENS: '1', AGENT_REASONING_EFFORT: 'extreme' });
    assert.equal(wild.requestTimeoutMs, 900_000);
    assert.equal(wild.maxRetries, 0);
    assert.deepEqual(wild.generation, { temperature: 2, maxTokens: 256 });
    assert.equal(readModelSettings({ AGENT_TEMPERATURE: 'warm' }).generation.temperature, undefined);
    assert.equal(readModelSettings({ AGENT_TEMPERATURE: '0' }).generation.temperature, 0);
});

test('generation settings reach the request body under OpenAI names, and only when set', async () => {
    assert.deepEqual(generationBody({}), {});
    assert.deepEqual(generationBody({ temperature: 0, maxTokens: 512, reasoningEffort: 'low' }), { temperature: 0, max_tokens: 512, reasoning_effort: 'low' });
    const root = await workspace();
    const seen = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools({ root }), emit: sink().emit, generation: { temperature: 0.2, maxTokens: 1000 }, fetchImpl: scripted([answer('done')], seen) });
    assert.equal(seen[0].body.temperature, 0.2);
    assert.equal(seen[0].body.max_tokens, 1000);
    assert.equal('reasoning_effort' in seen[0].body, false);
    const plain = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools({ root }), emit: sink().emit, fetchImpl: scripted([answer('done')], plain) });
    assert.equal('temperature' in plain[0].body, false);
});

test('the retry count is the operator\'s: zero retries means one attempt', async () => {
    const root = await workspace();
    let calls = 0;
    await assert.rejects(
        runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit: sink().emit, maxRetries: 0, fetchImpl: async () => { calls += 1; return new Response('busy', { status: 503 }); } }),
        /503/,
    );
    assert.equal(calls, 1);
});

test('the sharing tools are offered only when enabled, send small messages, and never end the turn', async () => {
    const root = await workspace();
    const sent = [];
    const emit = {
        delta() {}, toolStart() {}, toolEnd() {},
        comment: (value) => sent.push(['comment', value]),
        remember: (value) => sent.push(['remember', value]),
        claim: (value) => sent.push(['claim', value]),
        message: (value) => sent.push(['message', value]),
    };
    const seen = [];
    const result = await runAgent({
        prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit, canComment: true, canShare: true,
        fetchImpl: scripted([
            toolCall('a', 'post_comment', {}),
            toolCall('b', 'post_comment', { key: 'plan', kind: 'plan', body: 'I will change the parser.' }),
            toolCall('c', 'remember', { title: 'Parser', body: 'Never allocate in the hot path.' }),
            toolCall('d', 'declare_work', { paths: ['src/parser/'], intent: 'rewrite' }),
            toolCall('e', 'message_agents', { to: 'all', body: 'I am in src/parser.' }),
            answer('done'),
        ], seen),
    });
    assert.equal(result.summary, 'done');
    assert.deepEqual(sent.map(([kind]) => kind), ['comment', 'remember', 'claim', 'message']);
    assert.equal(sent[0][1].key, 'plan');
    const names = seen[0].body.tools.map((tool) => tool.function.name);
    for (const name of ['post_comment', 'remember', 'declare_work', 'message_agents']) assert.ok(names.includes(name), name);

    // Not enabled: not offered.
    const off = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit, fetchImpl: scripted([answer('done')], off) });
    const offNames = off[0].body.tools.map((tool) => tool.function.name);
    assert.ok(!offNames.includes('post_comment') && !offNames.includes('remember') && !offNames.includes('declare_work') && !offNames.includes('message_agents'));

    // Comments off but sharing on: no comment tool.
    const partial = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit, canShare: true, fetchImpl: scripted([answer('done')], partial) });
    const partialNames = partial[0].body.tools.map((tool) => tool.function.name);
    assert.ok(!partialNames.includes('post_comment') && partialNames.includes('remember'));
});

test('request_context accepts memory (with search words) and activity', () => {
    const built = buildContextRequest({ requests: [{ kind: 'memory', ref: 'retry policy' }, { kind: 'memory' }, { kind: 'activity' }] });
    assert.equal(built.count, 2);
    assert.match(built.summary, /"kind":"memory"/);
    assert.match(built.summary, /"kind":"activity"/);
});

test('request_context accepts environments without a ref', () => {
    const built = buildContextRequest({ requests: [{ kind: 'environments', reason: 'where do I test?' }] });
    assert.equal(built.count, 1);
    assert.match(built.summary, /"kind":"environments"/);
});

const envEmit = (sent) => ({
    delta() {}, toolStart() {}, toolEnd(id, ok, output) { sent.push(['end', ok, output]); },
    environment: (value) => sent.push(['environment', value]),
    environmentRequest: (value) => sent.push(['environment-request', value]),
});
const goodEnv = { name: 'staging.eu-1', kind: 'staging', base_url: 'https://stage.example.com', api_url: 'https://api.stage.example.com', notes: 'Login with the seeded user.', verified: true };

test('environment tools are offered only with the testing tools, emit exact payloads and never end the turn', async () => {
    const root = await workspace();
    const sent = [];
    const seen = [];
    const result = await runAgent({
        prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: envEmit(sent), canTestEnvironments: true,
        fetchImpl: scripted([
            toolCall('a', 'register_environment', { ...goodEnv, verified: 'yes' }),
            toolCall('b', 'request_environment', { need: 'a staging URL for the admin app', reason: 'to run the checkout flow' }),
            answer('done'),
        ], seen),
    });
    assert.equal(result.summary, 'done');
    const names = seen[0].body.tools.map((tool) => tool.function.name);
    assert.ok(names.includes('register_environment') && names.includes('request_environment'));
    assert.deepEqual(sent.filter(([kind]) => kind !== 'end'), [
        ['environment', { name: 'staging.eu-1', kind: 'staging', base_url: 'https://stage.example.com', api_url: 'https://api.stage.example.com', notes: 'Login with the seeded user.', verified: false }],
        ['environment-request', { need: 'a staging URL for the admin app', reason: 'to run the checkout flow' }],
    ]);
    const toolMessages = seen[2].body.messages.filter((message) => message.role === 'tool').map((message) => message.content);
    assert.ok(toolMessages.every((content) => /Noted, the platform will show it to the team/.test(content)));

    const off = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: envEmit([]), fetchImpl: scripted([answer('done')], off) });
    assert.ok(!off[0].body.tools.some((tool) => /environment/.test(tool.function.name)));
    // Offered by the loop only when the emitter can carry them.
    const quiet = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: { delta() {}, toolStart() {}, toolEnd() {} }, canTestEnvironments: true, fetchImpl: scripted([answer('done')], quiet) });
    assert.ok(!quiet[0].body.tools.some((tool) => /environment/.test(tool.function.name)));
});

test('environment tools validate their input and are capped per run', async () => {
    const root = await workspace();
    const sent = [];
    const bad = [
        { ...goodEnv, name: 'Has Space' },
        { ...goodEnv, name: 'x'.repeat(41) },
        { ...goodEnv, kind: 'Not A Label' },
        { ...goodEnv, base_url: 'ftp://stage.example.com' },
        { ...goodEnv, base_url: 'https://u:p@stage.example.com' },
        { ...goodEnv, api_url: 'file:///etc/passwd' },
        { ...goodEnv, notes: '' },
    ];
    const script = [
        ...bad.map((args, i) => toolCall(`bad${i}`, 'register_environment', args)),
        toolCall('empty', 'request_environment', { reason: 'x' }),
        ...Array.from({ length: 6 }, (_, i) => toolCall(`ok${i}`, 'register_environment', { ...goodEnv, name: `env-${i}`, notes: 'n'.repeat(900) })),
        ...Array.from({ length: 3 }, (_, i) => toolCall(`rq${i}`, 'request_environment', { need: 'n'.repeat(400), reason: 'r' })),
        answer('done'),
    ];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: envEmit(sent), canTestEnvironments: true, fetchImpl: scripted(script) });
    const registered = sent.filter(([kind]) => kind === 'environment');
    const requested = sent.filter(([kind]) => kind === 'environment-request');
    assert.equal(registered.length, 5);
    assert.equal(registered[0][1].notes.length, 600);
    assert.equal(requested.length, 2);
    assert.equal(requested[0][1].need.length, 300);
    const failures = sent.filter(([kind, ok]) => kind === 'end' && ok === false).map(([, , output]) => output);
    assert.equal(failures.length, bad.length + 1 + 1 + 1);
    assert.ok(failures.some((text) => /at most 5/.test(text)) && failures.some((text) => /at most 2/.test(text)));
    assert.equal(normalizeEnvironment({ ...goodEnv, api_url: undefined }).environment.api_url, undefined);
});

// ---- explore ---------------------------------------------------------------------------------------------------------

import { EXPLORE_TOOLS, EXPLORE_SYSTEM, readExploreSettings } from './agent-loop.mjs';

test('readExploreSettings: on by default, off with AGENT_EXPLORE=0, steps clamped', () => {
    assert.deepEqual(readExploreSettings({}), { enabled: true, steps: 12 });
    assert.equal(readExploreSettings({ AGENT_EXPLORE: '0' }).enabled, false);
    assert.equal(readExploreSettings({ AGENT_EXPLORE: '1' }).enabled, true);
    assert.equal(readExploreSettings({ AGENT_EXPLORE_STEPS: '20' }).steps, 20);
    assert.equal(readExploreSettings({ AGENT_EXPLORE_STEPS: '1' }).steps, 3);
    assert.equal(readExploreSettings({ AGENT_EXPLORE_STEPS: '999' }).steps, 40);
    assert.equal(readExploreSettings({ AGENT_EXPLORE_STEPS: 'x' }).steps, 12);
});

test('explore runs a read-only sub-loop with a fresh context and returns only its answer', async () => {
    const root = await workspace();
    const seen = [];
    const usages = [];
    const { events, emit } = wireSink();
    emit.usage = (u) => usages.push(u);
    const withUsage = (body, total) => ({ ...body, usage: { prompt_tokens: total, completion_tokens: 0, total_tokens: total } });
    const result = await runAgent({
        prompt: 'fix add',
        model: 'm',
        baseUrl: 'http://router/v1/',
        // The main loop has every tool; the explorer gets the read-only box only.
        tools: createTools({ root }),
        explore: { tools: createTools({ root, readOnly: true, enabled: EXPLORE_TOOLS }), steps: 5 },
        emit,
        fetchImpl: scripted([
            withUsage(toolCall('c1', 'explore', { question: 'where is add defined?' }), 10),
            withUsage(toolCall('s1', 'read_file', { path: 'calc.py' }), 4),
            withUsage(toolCall('s2', 'write_file', { path: 'calc.py', content: 'hacked' }), 4),
            withUsage(answer('add is in calc.py line 1. ' + 'z'.repeat(6000)), 4),
            withUsage(answer('done'), 10),
        ], seen),
    });
    assert.equal(result.summary, 'done');

    // The main loop was offered explore; the sub-loop was not (and had no write or shell tools).
    const names = (body) => body.tools.map((t) => t.function.name);
    assert.ok(names(seen[0].body).includes('explore'));
    assert.ok(names(seen[0].body).includes('write_file'));
    const sub = seen[1].body;
    assert.deepEqual(names(sub).sort(), [...EXPLORE_TOOLS.filter((n) => n !== 'outline' && n !== 'git_log' && n !== 'git_show' && n !== 'git_blame'), 'outline', 'git_log', 'git_show', 'git_blame'].sort());
    assert.ok(!names(sub).includes('explore') && !names(sub).includes('run_command') && !names(sub).includes('write_file'));
    assert.ok(!names(sub).includes('request_information'), 'the explorer never asks questions');
    // Fresh context: the system prompt of the explorer and the question only.
    assert.equal(sub.messages.length, 2);
    assert.equal(sub.messages[0].content, EXPLORE_SYSTEM);
    assert.equal(sub.messages[1].content, 'where is add defined?');
    // The write attempt did not happen.
    assert.equal(await readFile(path.join(root, 'calc.py'), 'utf8'), 'def add(a, b):\n    return a - b\n');
    assert.match(seen[3].body.messages.at(-1).content, /Unknown tool "write_file"/);

    // The main context received only the capped answer, not the sub-loop's steps.
    const toolMessage = seen[4].body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c1');
    assert.match(toolMessage.content, /^add is in calc\.py line 1\./);
    assert.ok(toolMessage.content.length <= 4001, String(toolMessage.content.length));
    assert.equal(seen[4].body.messages.filter((m) => m.role === 'tool').length, 1);
    // Only the main loop shows tool events (the sub-loop is silent), and the tokens of both are counted.
    assert.deepEqual(events.filter((e) => e[0] === 'start').map((e) => e[1]), ['explore']);
    assert.equal(usages.at(-1).total, 10 + 12 + 10);
    assert.equal(usages.at(-1).requests, 5);
});

test('explore is not offered without it, rejects an empty question, and a failing explorer does not end the main run', async () => {
    const root = await workspace();
    const seen = [];
    const { emit } = wireSink();
    await runAgent({ prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit, fetchImpl: scripted([answer('ok')], seen) });
    assert.ok(!seen[0].body.tools.some((t) => t.function.name === 'explore'));

    const seen2 = [];
    const result = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit, maxRetries: 0,
        explore: { tools: createTools({ root, readOnly: true, enabled: EXPLORE_TOOLS }), steps: 3 },
        fetchImpl: scripted([
            toolCall('e1', 'explore', { question: '  ' }),
            toolCall('e2', 'explore', { question: 'q' }),
            () => new Response('boom', { status: 500 }),
            answer('carried on'),
        ], seen2),
    });
    assert.equal(result.summary, 'carried on');
    const tools = seen2.at(-1).body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
    assert.match(tools[0], /^ERROR: give a question/);
    assert.match(tools[1], /^ERROR: The explorer could not finish/);
});

test('an explorer that runs out of steps still answers (wrap-up) and never nests', async () => {
    const root = await workspace();
    const seen = [];
    const { emit } = wireSink();
    const result = await runAgent({
        prompt: 'x', model: 'm', baseUrl: 'http://r/v1', tools: createTools({ root }), emit,
        explore: { tools: createTools({ root, readOnly: true, enabled: EXPLORE_TOOLS }), steps: 3 },
        fetchImpl: scripted([
            toolCall('e1', 'explore', { question: 'q' }),
            toolCall('s1', 'list_files', {}),
            toolCall('s2', 'explore', { question: 'nested?' }),
            answer('partial findings'),
            answer('final'),
        ], seen),
    });
    assert.equal(result.summary, 'final');
    // The nested call was unknown to the explorer; its last step had no tools at all.
    assert.match(seen[3].body.messages.at(-2).content, /Unknown tool "explore"/);
    assert.equal(seen[3].body.tools, undefined);
    assert.match(seen[4].body.messages.find((m) => m.tool_call_id === 'e1').content, /partial findings/);
});

const goodCapabilities = [
    { kind: 'web_host', hosts: ['PyPI.org', 'files.pythonhosted.org'], reason: 'install deps' },
    { kind: 'budget', steps: 40, minutes: 20, reason: 'big refactor' },
    { kind: 'secret', name: 'NPM_TOKEN', reason: 'publish' },
    { kind: 'tool', server: 'my-mcp.v1', reason: 'query the tracker' },
    { kind: 'approval', action: 'drop the table', risk: 'data loss', reason: 'migration' },
];

test('request_capability builds the explanation plus the block the controller parses', () => {
    const { count, summary } = buildCapabilityRequest({ requests: goodCapabilities.slice(0, 4) });
    assert.equal(count, 4);
    assert.match(summary, /waiting for a decision/);
    const block = /```agent-capability\n(.*)\n```/s.exec(summary)[1];
    assert.deepEqual(JSON.parse(block).requests[0], { kind: 'web_host', hosts: ['pypi.org', 'files.pythonhosted.org'], reason: 'install deps' });
    assert.deepEqual(JSON.parse(block).requests[1], { kind: 'budget', steps: 40, minutes: 20, reason: 'big refactor' });
    const res = buildCapabilityRequest({ requests: [{ kind: 'resources', memoryMb: 4096, cpus: 2, reason: 'build' }, goodCapabilities[4]] });
    assert.equal(res.count, 2);
    assert.deepEqual(JSON.parse(/```agent-capability\n(.*)\n```/s.exec(res.summary)[1]).requests[0], { kind: 'resources', memoryMb: 4096, cpus: 2, reason: 'build' });
});

test('request_capability rejects invalid requests as a whole', () => {
    const bad = [
        [],
        goodCapabilities.concat(goodCapabilities).slice(0, 5),
        [{ kind: 'nope', reason: 'r' }],
        [{ kind: 'web_host', hosts: ['https://pypi.org'], reason: 'r' }],
        [{ kind: 'web_host', hosts: ['pypi.org:443'], reason: 'r' }],
        [{ kind: 'web_host', hosts: ['pypi.org/simple'], reason: 'r' }],
        [{ kind: 'web_host', hosts: [], reason: 'r' }],
        [{ kind: 'web_host', hosts: Array.from({ length: 9 }, (_, i) => `h${i}.com`), reason: 'r' }],
        [{ kind: 'budget', reason: 'r' }],
        [{ kind: 'budget', steps: 201, reason: 'r' }],
        [{ kind: 'budget', minutes: 121, reason: 'r' }],
        [{ kind: 'secret', name: 'npm_token', reason: 'r' }],
        [{ kind: 'tool', server: 'a b', reason: 'r' }],
        [{ kind: 'approval', risk: 'x', reason: 'r' }],
        [{ kind: 'approval', action: 'x'.repeat(301), reason: 'r' }],
        [{ kind: 'approval', action: 'x', risk: 'y'.repeat(301), reason: 'r' }],
        [{ kind: 'resources', reason: 'r' }],
        [{ kind: 'resources', memoryMb: 8193, reason: 'r' }],
        [{ kind: 'resources', cpus: 5, reason: 'r' }],
        [{ kind: 'secret', name: 'NPM_TOKEN', reason: 'r'.repeat(301) }],
        [{ kind: 'secret', name: 'NPM_TOKEN' }],
    ];
    for (const requests of bad) {
        const built = buildCapabilityRequest({ requests });
        assert.equal(built.count, 0, JSON.stringify(requests));
        assert.ok(built.error);
    }
});

test('the request_capability tool is only offered when allowed, refuses invalid calls, and ends the turn on the block', async () => {
    const root = await workspace();
    const seen = [];
    const { emit, events } = sink();
    const invalid = toolCall('c1', 'request_capability', { requests: [{ kind: 'web_host', hosts: ['https://pypi.org'], reason: 'r' }] });
    const valid = toolCall('c2', 'request_capability', { requests: [{ kind: 'web_host', hosts: ['pypi.org'], reason: 'install deps' }] });
    const result = await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit, canRequestCapability: true, fetchImpl: scripted([invalid, valid], seen) });
    assert.ok(seen[0].body.tools.some((tool) => tool.function.name === 'request_capability'));
    assert.equal(seen.length, 2);
    assert.match(JSON.stringify(seen[1].body.messages), /ERROR/);
    assert.match(result.summary, /```agent-capability/);
    assert.ok(events.some(([kind, text]) => kind === 'delta' && /agent-capability/.test(text)));

    const off = [];
    await runAgent({ prompt: 'p', model: 'm', baseUrl: 'http://x/v1', tools: createTools(root), emit: sink().emit, fetchImpl: scripted([answer('done')], off) });
    assert.ok(!off[0].body.tools.some((tool) => tool.function.name === 'request_capability'));
});

test('buildCapabilityRequest: an action names the platform tool and its target', () => {
    const ok = buildCapabilityRequest({ requests: [{ kind: 'action', tool: 'ticket_create', target: 'github:acme/app', reason: 'file the follow-up' }] });
    assert.equal(ok.count, 1);
    assert.match(ok.summary, /"kind":"action","tool":"ticket_create","target":"github:acme\/app"/);
    assert.equal(buildCapabilityRequest({ requests: [{ kind: 'action', reason: 'r' }] }).count, 0);
    assert.equal(buildCapabilityRequest({ requests: [{ kind: 'action', tool: 'Bad Tool', reason: 'r' }] }).count, 0);
});
