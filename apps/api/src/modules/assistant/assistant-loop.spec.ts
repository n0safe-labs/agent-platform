import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatResult, ChatTool } from '@agent-platform/plugin-sdk';
import { MAX_TOOL_RESULT_CHARS, STOPPED_TEXT, type LoopMessage, type LoopSink, buildSystemPrompt, capToolText, dedupeActions, jobAction, parseToolArguments, runAssistantLoop, trimHistory, type LoopModel, type LoopTools } from './assistant-loop';

const answer = (content: string): ChatResult => ({ message: { role: 'assistant', content } });
const call = (name: string, args: string, id = 'c1'): ChatResult => ({ message: { role: 'assistant', content: '', toolCalls: [{ id, name, arguments: args }] } });

function scripted(script: Array<ChatResult | Error>) {
    const seen: Array<{ messages: ChatMessage[]; tools: ChatTool[] }> = [];
    const model: LoopModel = {
        async chat(input) {
            seen.push({ messages: input.messages.map((m) => ({ ...m })), tools: input.tools });
            const next = script.shift();
            if (!next) throw new Error('script exhausted');
            if (next instanceof Error) throw next;
            return next;
        },
    };
    return { model, seen };
}

const tools = (execute: LoopTools['execute'] = async () => ({ text: 'ok' })): LoopTools => ({
    definitions: [{ name: 'find_projects', description: 'find', parameters: { type: 'object' } }, { name: 'start_review', description: 'go', parameters: { type: 'object' } }],
    execute: vi.fn(execute),
});

const user = (content: string): ChatMessage => ({ role: 'user', content });

describe('the assistant loop', () => {
    it('answers without tools', async () => {
        const { model, seen } = scripted([answer('Hello!')]);
        const out = await runAssistantLoop({ model, tools: tools(), system: 'sys', history: [user('hi')] });
        expect(out.messages).toEqual([{ role: 'assistant', content: 'Hello!', actions: [] }]);
        expect(out.failed).toBe(false);
        expect(seen[0]!.messages[0]).toEqual({ role: 'system', content: 'sys' });
    });

    it('runs one tool call, feeds the result back, then answers; actions land on the tool message', async () => {
        const { model, seen } = scripted([call('start_review', '{"target":"pr 103"}'), answer('Started: /jobs/j1')]);
        const t = tools(async () => ({ text: 'Started job j1', actions: [jobAction('j1', 'Review of pull request #103')] }));
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('review pr 103')] });
        expect(out.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
        expect(out.messages[1]).toMatchObject({ toolName: 'start_review', toolCallId: 'c1', actions: [{ kind: 'job_started', jobId: 'j1', href: '/jobs/j1' }] });
        expect(t.execute).toHaveBeenCalledWith('start_review', { target: 'pr 103' });
        const second = seen[1]!.messages;
        expect(second.at(-2)).toMatchObject({ role: 'assistant', toolCalls: [{ id: 'c1', name: 'start_review' }] });
        expect(second.at(-1)).toEqual({ role: 'tool', content: 'Started job j1', toolCallId: 'c1' });
        expect(out.rounds).toBe(1);
    });

    it('gives invalid arguments back to the model as an error it can fix, without running the tool', async () => {
        const { model, seen } = scripted([call('find_projects', '{not json'), call('find_projects', '{"query":"x"}', 'c2'), answer('done')]);
        const t = tools();
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('x')] });
        expect(t.execute).toHaveBeenCalledTimes(1);
        expect(t.execute).toHaveBeenCalledWith('find_projects', { query: 'x' });
        expect(seen[1]!.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringContaining('not valid JSON') });
        expect(out.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'done' });
    });

    it('reports an unknown tool and a throwing tool as tool errors, not as a crash', async () => {
        const { model } = scripted([call('nope', '{}'), call('find_projects', '{}', 'c2'), answer('fine')]);
        const t = tools(async () => {
            throw new Error('boom\n    at stack line');
        });
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('x')] });
        const toolMessages = out.messages.filter((m) => m.role === 'tool');
        expect(toolMessages[0]!.content).toContain('no tool called "nope"');
        expect(toolMessages[1]!.content).toBe('Error: boom');
        expect(out.failed).toBe(false);
    });

    it('stops after the round cap and makes the model answer without tools', async () => {
        const script: Array<ChatResult | Error> = Array.from({ length: 8 }, (_, i) => call('find_projects', '{}', `c${i}`));
        script.push(answer('Here is what I found so far.'));
        const { model, seen } = scripted(script);
        const t = tools();
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('x')], maxRounds: 8 });
        expect(t.execute).toHaveBeenCalledTimes(8);
        expect(seen).toHaveLength(9);
        expect(seen[8]!.tools).toEqual([]);
        expect(out.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Here is what I found so far.' });
    });

    it('never loops forever when the model keeps asking for tools on the last turn', async () => {
        const script: Array<ChatResult | Error> = Array.from({ length: 3 }, (_, i) => call('find_projects', '{}', `c${i}`));
        const { model } = scripted(script);
        const out = await runAssistantLoop({ model, tools: tools(), system: 's', history: [user('x')], maxRounds: 2 });
        expect(out.messages.at(-1)!.role).toBe('assistant');
        expect(out.messages.at(-1)!.content).toContain('steps');
    });

    it('caps each tool result', async () => {
        const { model } = scripted([call('find_projects', '{}'), answer('ok')]);
        const out = await runAssistantLoop({ model, tools: tools(async () => ({ text: 'x'.repeat(20_000) })), system: 's', history: [user('x')] });
        expect(out.messages[1]!.content.length).toBeLessThan(MAX_TOOL_RESULT_CHARS + 60);
        expect(out.messages[1]!.content).toContain('more characters');
    });

    it('turns a model failure into an assistant message, keeping what was already started visible', async () => {
        const { model } = scripted([call('start_review', '{}'), new Error('The API answered 500: sk-secret')]);
        const t = tools(async () => ({ text: 'Started', actions: [jobAction('j9', 'Review')] }));
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('x')], describeError: (e) => (e as Error).message.replace('sk-secret', '***') });
        const last = out.messages.at(-1)!;
        expect(out.failed).toBe(true);
        expect(last.role).toBe('assistant');
        expect(last.content).toContain('I could not finish: The API answered 500: ***');
        expect(last.content).toContain('Some work was already started');
    });

    it('stops when the time budget is spent', async () => {
        let now = 0;
        const { model } = scripted([call('find_projects', '{}'), answer('never')]);
        const t = tools(async () => {
            now += 100_000;
            return { text: 'slow' };
        });
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('x')], clock: () => now, budgetMs: 90_000 });
        expect(out.failed).toBe(true);
        expect(out.messages.at(-1)!.content).toContain('ran out of time');
    });

    it('sends only the trimmed history', async () => {
        const history: ChatMessage[] = Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? user(`u${i}`) : { role: 'assistant' as const, content: `a${i}` }));
        const { model, seen } = scripted([answer('ok')]);
        await runAssistantLoop({ model, tools: tools(), system: 's', history });
        expect(seen[0]!.messages).toHaveLength(31);
    });
});

describe('incremental persistence and stop', () => {
    const memorySink = () => {
        const log: string[] = [];
        const rows = new Map<string, LoopMessage>();
        const sink: LoopSink = {
            async persist(message) {
                const id = `r${rows.size + 1}`;
                rows.set(id, message);
                log.push(`persist ${message.role}${message.tool ? `:${message.tool.status}` : ''}`);
                return id;
            },
            async update(id, message) {
                rows.set(id, message);
                log.push(`update ${message.tool?.status}`);
            },
        };
        return { sink, log, rows };
    };

    it('stores the request, a running tool row, then the same row finished, then the answer', async () => {
        const { sink, log, rows } = memorySink();
        const { model } = scripted([call('find_projects', '{"query":"deployer","apiToken":"s3cret"}'), answer('Done')]);
        const card = { type: 'refused' as const, reason: 'nope' };
        const t = tools(async () => {
            expect(log).toEqual(['persist assistant', 'persist tool:running']);
            return { text: 'found', card };
        });
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('x')], sink });
        expect(log).toEqual(['persist assistant', 'persist tool:running', 'update ok', 'persist assistant']);
        expect(rows.get('r2')).toMatchObject({ role: 'tool', content: 'found', tool: { status: 'ok', card, label: 'Looked up projects matching “deployer”', args: { query: 'deployer' }, error: null } });
        expect(rows.get('r2')!.tool!.ms).toEqual(expect.any(Number));
        expect(JSON.stringify([...rows.values()].map((m) => m.tool))).not.toContain('s3cret');
        expect(out.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
    });

    it('closes a failing tool as error without a card', async () => {
        const { sink, rows } = memorySink();
        const { model } = scripted([call('find_projects', '{}'), answer('ok')]);
        await runAssistantLoop({ model, tools: tools(async () => { throw new Error('boom\n at x'); }), system: 's', history: [user('x')], sink });
        expect(rows.get('r2')!.tool).toMatchObject({ status: 'error', error: 'boom', card: null });
    });

    it('stop mid-tool: the tool row is closed as error, "Stopped." is stored, nothing else runs', async () => {
        const { sink, log, rows } = memorySink();
        const stop = new AbortController();
        const { model } = scripted([call('find_projects', '{}'), answer('never')]);
        const t = tools(() => new Promise(() => undefined));
        const pending = runAssistantLoop({ model, tools: t, system: 's', history: [user('x')], sink, signal: stop.signal });
        await new Promise((resolve) => setTimeout(resolve, 10));
        stop.abort();
        const out = await pending;
        expect(out.stopped).toBe(true);
        expect(rows.get('r2')!.tool).toMatchObject({ status: 'error', error: STOPPED_TEXT });
        expect(out.messages.at(-1)).toMatchObject({ role: 'assistant', content: STOPPED_TEXT });
        expect(log.at(-1)).toBe('persist assistant');
    });

    it('stop before the model answers passes the signal on and ends with "Stopped."', async () => {
        const stop = new AbortController();
        let seenSignal: AbortSignal | undefined;
        const model: LoopModel = {
            chat: (input) => {
                seenSignal = input.signal;
                return new Promise((_, reject) => input.signal.addEventListener('abort', () => reject(new Error('aborted'))));
            },
        };
        const pending = runAssistantLoop({ model, tools: tools(), system: 's', history: [user('x')], signal: stop.signal });
        await new Promise((resolve) => setTimeout(resolve, 5));
        stop.abort();
        const out = await pending;
        expect(seenSignal!.aborted).toBe(true);
        expect(out).toMatchObject({ stopped: true, failed: false });
        expect(out.messages).toEqual([{ role: 'assistant', content: STOPPED_TEXT, actions: [] }]);
    });
});

describe('trimHistory', () => {
    const many = (n: number): ChatMessage[] => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? user(`u${i}`) : { role: 'assistant', content: `a${i}` }));

    it('leaves short histories alone', () => {
        expect(trimHistory(many(10))).toHaveLength(10);
    });

    it('keeps the last 30 and the first user message', () => {
        const trimmed = trimHistory(many(50));
        expect(trimmed).toHaveLength(30);
        expect(trimmed[0]).toEqual(user('u0'));
        expect(trimmed.at(-1)).toEqual({ role: 'assistant', content: 'a49' });
    });

    it('never starts the kept tail with an orphan tool answer', () => {
        const history: ChatMessage[] = [user('first'), ...Array.from({ length: 40 }, (_, i): ChatMessage => (i % 3 === 0 ? { role: 'assistant', content: '', toolCalls: [{ id: `c${i}`, name: 't', arguments: '{}' }] } : i % 3 === 1 ? { role: 'tool', content: 'r', toolCallId: `c${i - 1}` } : { role: 'assistant', content: 'x' }))];
        const trimmed = trimHistory(history, 10);
        expect(trimmed[0]).toEqual(user('first'));
        expect(trimmed[1]!.role).not.toBe('tool');
        expect(trimmed.length).toBeLessThanOrEqual(10);
    });
});

describe('parseToolArguments', () => {
    it('accepts objects and empty arguments', () => {
        expect(parseToolArguments('{"a":1}')).toEqual({ ok: true, args: { a: 1 } });
        expect(parseToolArguments('  ')).toEqual({ ok: true, args: {} });
    });
    it('explains what is wrong otherwise', () => {
        expect(parseToolArguments('{oops')).toMatchObject({ ok: false });
        expect(parseToolArguments('[1]')).toMatchObject({ ok: false, error: expect.stringContaining('object') });
        expect(parseToolArguments('"x"')).toMatchObject({ ok: false });
    });
});

describe('small helpers', () => {
    it('caps text', () => {
        expect(capToolText('abc', 10)).toBe('abc');
        expect(capToolText('abcdefghij', 4)).toMatch(/^abcd\n\[cut: 6 more characters\]$/);
    });

    it('shows a repeated card once', () => {
        const a = jobAction('j1', 'Review');
        expect(dedupeActions([a, { ...a }, jobAction('j2', 'Review')])).toHaveLength(2);
    });

    it('the system prompt tells the model the dashboard draws cards and not to repeat them', () => {
        const prompt = buildSystemPrompt({ role: 'admin', today: 'x' });
        expect(prompt).toMatch(/draws a card/);
        expect(prompt).toMatch(/never repeat what a card shows/);
        expect(prompt).toMatch(/what you started in one sentence/);
    });

    it('the system prompt carries the role, the date, the scope and the safety rules', () => {
        const admin = buildSystemPrompt({ role: 'admin', today: '2026-11-12', scope: 'github:N0SAFE/deployer' });
        expect(admin).toContain('administrator');
        expect(admin).toContain('2026-11-12');
        expect(admin).toContain('github:N0SAFE/deployer');
        expect(admin).toMatch(/untrusted/i);
        expect(admin).toMatch(/ONE short question/);
        expect(buildSystemPrompt({ role: 'viewer', today: 'x' })).toContain('member (cannot');
    });

    it('carries the two conversation modes into the prompt', () => {
        const manual = buildSystemPrompt({ role: 'admin', today: 'x', autoAgents: false });
        expect(manual).toContain('Auto sub-agents are OFF');
        expect(manual).toContain('only when the person explicitly asks');
        expect(buildSystemPrompt({ role: 'admin', today: 'x', autoAgents: true })).toContain('Auto sub-agents are ON');
        const planned = buildSystemPrompt({ role: 'admin', today: 'x', planMode: true });
        expect(planned).toContain('PLAN MODE is on');
        expect(planned).toContain('Do not call any tool');
        expect(planned).toContain('```plan');
    });

    it('parses the suggestions block of the final answer into the message and strips it', async () => {
        const { model } = scripted([answer('It is #12.\n\n```suggestions\n["Review it", "Show checks", "a", "four"]\n```')]);
        const out = await runAssistantLoop({ model, tools: tools(), system: 's', history: [user('x')] });
        expect(out.messages).toEqual([{ role: 'assistant', content: 'It is #12.', actions: [], suggestions: ['Review it', 'Show checks', 'a'] }]);
    });

    it('error messages carry no suggestions', async () => {
        const { model } = scripted([new Error('boom')]);
        const out = await runAssistantLoop({ model, tools: tools(), system: 's', history: [user('x')] });
        expect(out.failed).toBe(true);
        expect(out.messages.at(-1)).not.toHaveProperty('suggestions');
    });

    it('stores the request of a proposal with the tool row but not for a failed call', async () => {
        const { model } = scripted([call('propose_action', '{}'), call('propose_action', '{}', 'c2'), answer('ok')]);
        let n = 0;
        const t = tools(async () => (++n === 1 ? { text: 'shown', request: { tool: 'start_review', args: { a: 1 } } } : { text: 'Error: bad', request: { tool: 'x', args: {} } }));
        t.definitions.push({ name: 'propose_action', description: '', parameters: { type: 'object' } });
        const out = await runAssistantLoop({ model, tools: t, system: 's', history: [user('x')] });
        const rows = out.messages.filter((m) => m.role === 'tool');
        expect(rows[0]!.tool!.request).toEqual({ tool: 'start_review', args: { a: 1 } });
        expect(rows[1]!.tool).not.toHaveProperty('request');
    });

    it('the prompt covers lookups instead of questions, one clarification, proposals and suggestions', () => {
        const prompt = buildSystemPrompt({ role: 'admin', today: 'x' });
        expect(prompt).toMatch(/ALWAYS look things up/);
        expect(prompt).toMatch(/list_pull_requests/);
        expect(prompt).toMatch(/propose_action/);
        expect(prompt).toMatch(/INFER/);
        expect(prompt).toMatch(/2 to 4 concrete options/);
        expect(prompt).toMatch(/get_job_log/);
        expect(prompt).toMatch(/list_inbox/);
        expect(prompt).toMatch(/```suggestions/);
        expect(prompt).toMatch(/which repository/);
    });
});
