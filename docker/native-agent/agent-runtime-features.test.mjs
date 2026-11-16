import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { runAgent } from './agent-loop.mjs';
import { createTools } from './tools.mjs';

const answer = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });
const call = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const dirs = [];
after(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }); });
async function workspace() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-runtime-'));
    dirs.push(root);
    return root;
}

function scripted(steps) {
    return async (_url, init) => {
        JSON.parse(init.body);
        const next = steps.shift();
        if (!next) throw new Error('no more scripted responses');
        return json(next);
    };
}

const collector = () => {
    const cards = [];
    return { cards, emit: { delta() {}, toolStart() {}, toolEnd() {}, present: (card) => cards.push(card) } };
};

test('plan_write stores a living plan card and returns the graph', async () => {
    const root = await workspace();
    const tools = createTools({ root });
    const emitted = collector();
    const result = await runAgent({
        prompt: 'Plan and answer',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        sleepImpl: async () => {},
        fetchImpl: scripted([
            call('p1', 'plan_write', { goal: 'Ship', steps: [{ id: 'a', title: 'Read' }, { id: 'b', title: 'Write', dependsOn: ['a'], status: 'in_progress' }] }),
            answer('Done.'),
        ]),
    });
    assert.equal(result.plan.steps.length, 2);
    assert.deepEqual(result.plan.steps[1].dependsOn, ['a']);
    const card = emitted.cards.find((entry) => entry.key === 'plan-graph');
    assert.ok(card);
    assert.match(card.body, /agent-plan/);
});

test('dry-run confirm holds the first write and applies it after confirm:true', async () => {
    const root = await workspace();
    const tools = createTools({ root });
    const emitted = collector();
    const result = await runAgent({
        prompt: 'Create a file',
        model: 'm',
        baseUrl: 'http://r/v1',
        tools,
        emit: emitted.emit,
        sleepImpl: async () => {},
        dryRun: 'confirm',
        selfCheck: false,
        fetchImpl: scripted([
            call('w1', 'write_file', { path: 'a.txt', content: 'hello' }),
            call('w2', 'write_file', { path: 'a.txt', content: 'hello', confirm: true }),
            answer('Done.'),
        ]),
    });
    assert.equal(result.summary, 'Done.');
    assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'hello');
    const cards = emitted.cards.filter((entry) => entry.key === 'dry-run');
    assert.equal(cards.length, 2);
    assert.equal(cards[0].facts.find((fact) => fact.label === 'Files').value, '1');
});
