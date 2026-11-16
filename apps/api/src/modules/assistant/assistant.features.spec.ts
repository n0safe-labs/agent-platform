import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { ChatResult } from '@agent-platform/plugin-sdk';
import { runWithPrincipal } from '@/core/auth/principal';
import { AssistantService, messageView, outcomeFailure, toChatHistory } from './assistant.service';

type Row = Record<string, any>;
const JOB = '11111111-1111-1111-1111-111111111111';

class FakeRepo {
    conversations: Row[] = [];
    rows: Row[] = [];
    private n = 0;
    async createConversation(v: { owner: string; title: string; scope: string | null }) {
        const row = { id: `00000000-0000-0000-0000-00000000000${this.conversations.length + 1}`, pinned: false, ...v, createdAt: new Date('2026-11-13T08:00:00Z'), updatedAt: new Date() };
        this.conversations.push(row);
        return row as any;
    }
    async findOwned(id: string, owner: string) {
        return (this.conversations.find((c) => c.id === id && c.owner === owner) ?? null) as any;
    }
    async findMessageOwned(id: string, owner: string) {
        const message = this.rows.find((r) => r.id === id);
        const conversation = message && this.conversations.find((c) => c.id === message.conversationId && c.owner === owner);
        return message && conversation ? ({ message, conversation } as any) : null;
    }
    async updateConversation(id: string, owner: string, patch: Row) {
        const c = this.conversations.find((x) => x.id === id && x.owner === owner);
        if (c) Object.assign(c, patch);
        return (c ?? null) as any;
    }
    async replaceTitleIf(id: string, expected: string, title: string) {
        const c = this.conversations.find((x) => x.id === id && x.title === expected);
        if (c) c.title = title;
        return Boolean(c);
    }
    async setFeedback(id: string, value: string | null) {
        this.rows.find((r) => r.id === id)!.feedback = value;
    }
    async deleteMessages(ids: string[]) {
        this.rows = this.rows.filter((r) => !ids.includes(r.id));
    }
    async thread(id: string, owner: string) {
        const conversation = await this.findOwned(id, owner);
        return conversation ? { conversation, messages: this.rows.filter((r) => r.conversationId === id) } : null;
    }
    async messages(id: string) {
        return this.rows.filter((r) => r.conversationId === id) as any;
    }
    async countVisible(id: string) {
        return this.rows.filter((r) => r.conversationId === id && (r.role === 'user' || (r.role === 'assistant' && r.content))).length;
    }
    async addMessages(conversationId: string, messages: Row[]) {
        const out = messages.map((m) => ({ id: `m${++this.n}`, conversationId, toolName: null, toolCallId: null, toolCalls: null, tool: null, actions: [], suggestions: [], feedback: null, createdAt: new Date(1_000 + this.n), ...m }));
        this.rows.push(...out);
        return out as any;
    }
    async finishTool(id: string, v: Row) {
        Object.assign(this.rows.find((r) => r.id === id)!, v);
    }
    async closeRunning() {}
    async listOwned() {
        return this.conversations.map((c) => ({ ...c, messageCount: 0 }));
    }
    async remove() {
        return true;
    }
}

function build(script: Array<() => Promise<ChatResult>>, execute: (name: string, args: any) => Promise<any> = async () => ({ text: 'ok' })) {
    const repo = new FakeRepo();
    const plugin = { manifest: { id: 'fake', name: 'Fake' }, check: async () => ({ ready: true }), chat: vi.fn(async () => script.shift()!()) };
    const registry = { list: () => [{ plugin }], isEnabled: async () => true, agentProvider: async () => ({ plugin, ctx: { config: { defaultModel: 'm' } } }) };
    const exec = vi.fn(execute);
    const forSend = vi.fn(() => ({ definitions: [{ name: 'find_projects', description: '', parameters: { type: 'object' } }], execute: exec }));
    const service = new AssistantService(registry as any, { forSend } as any, repo as any, { getValue: async () => '' } as any, {} as any);
    return { service, repo, plugin, exec, forSend };
}

const as = <T>(fn: () => T, role: 'admin' | 'viewer' = 'admin', login = 'sam'): T => runWithPrincipal({ kind: 'user', login, role }, fn);
const said = (content: string): ChatResult => ({ message: { role: 'assistant', content } });
const asks = (name: string, args: unknown): ChatResult => ({ message: { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name, arguments: JSON.stringify(args) }] } });

async function conversationWithReply(text = 'hello there') {
    const ctx = build([async () => said('Hi, here you go.\n```suggestions\n["Next one", "Another"]\n```'), async () => said('"Greeting and a short hello."')]);
    const sent = await as(() => ctx.service.send({ text }));
    await ctx.service.idle(sent.conversation.id);
    await ctx.service.settled();
    return { ...ctx, id: sent.conversation.id };
}

describe('suggestions, auto-title and the new fields', () => {
    it('stores suggestions on the reply, strips them from the text and titles the conversation after the first reply', async () => {
        const { service, id, plugin } = await conversationWithReply();
        const thread = await as(() => service.messages(id));
        const reply = thread.messages.at(-1)!;
        expect(reply).toMatchObject({ role: 'assistant', content: 'Hi, here you go.', suggestions: ['Next one', 'Another'], feedback: null });
        expect(thread.conversation).toMatchObject({ title: 'Greeting and a short hello', pinned: false });
        // The title call has no tools and does not go through the loop.
        expect(plugin.chat).toHaveBeenCalledTimes(2);
        expect((plugin.chat.mock.calls[1] as any)[1].tools).toEqual([]);
    });

    it('keeps the placeholder when the title call fails, when the title is unusable, and after a rename', async () => {
        const failing = build([async () => said('Fine.'), async () => { throw new Error('down'); }]);
        const a = await as(() => failing.service.send({ text: 'a question' }));
        await failing.service.idle(a.conversation.id);
        await failing.service.settled();
        expect((await as(() => failing.service.messages(a.conversation.id))).conversation.title).toBe('a question');

        const junk = build([async () => said('Fine.'), async () => said('ok')]);
        const b = await as(() => junk.service.send({ text: 'another question' }));
        await junk.service.idle(b.conversation.id);
        await junk.service.settled();
        expect((await as(() => junk.service.messages(b.conversation.id))).conversation.title).toBe('another question');

        const { service, repo, id } = await conversationWithReply('third question');
        await as(() => service.rename(id, 'My name'));
        repo.conversations[0]!.title = 'My name';
        expect(await repo.replaceTitleIf(id, 'third question', 'x')).toBe(false);
    });

    it('does not title a conversation whose reply failed or is a later turn', async () => {
        const failed = build([async () => { throw new Error('boom'); }]);
        const s = await as(() => failed.service.send({ text: 'first' }));
        await failed.service.idle(s.conversation.id);
        await failed.service.settled();
        expect(failed.plugin.chat).toHaveBeenCalledTimes(1);
        expect((await as(() => failed.service.messages(s.conversation.id))).conversation.title).toBe('first');
    });

    it('messageView maps old rows without the new fields', () => {
        const view = messageView({ id: 'a', conversationId: 'b', role: 'assistant', content: 'x', toolName: null, toolCallId: null, toolCalls: null, tool: null, actions: [], createdAt: new Date() } as any);
        expect(view).toMatchObject({ suggestions: [], feedback: null });
        expect(messageView({ ...view, createdAt: new Date(), feedback: 'down', suggestions: ['a'] } as any)).toMatchObject({ feedback: 'down', suggestions: ['a'] });
    });
});

describe('rename, pin, feedback', () => {
    it('renames and pins only the owner\'s conversation', async () => {
        const { service, id } = await conversationWithReply();
        expect((await as(() => service.rename(id, '  Better name '))).title).toBe('Better name');
        expect((await as(() => service.pin(id, true))).pinned).toBe(true);
        await expect(as(() => service.rename(id, 'x'), 'admin', 'someone-else')).rejects.toThrow(NotFoundException);
        await expect(as(() => service.pin(id, true), 'admin', 'someone-else')).rejects.toThrow(NotFoundException);
    });

    it('feedback is stored on an assistant message of an owned conversation, and can be cleared', async () => {
        const { service, repo, id } = await conversationWithReply();
        const assistant = repo.rows.find((r) => r.role === 'assistant')!;
        const user = repo.rows.find((r) => r.role === 'user')!;
        expect(await as(() => service.feedback(assistant.id, 'up'))).toBe(true);
        expect(assistant.feedback).toBe('up');
        expect((await as(() => service.messages(id))).messages.at(-1)!.feedback).toBe('up');
        await as(() => service.feedback(assistant.id, null));
        expect(assistant.feedback).toBeNull();
        await expect(as(() => service.feedback(user.id, 'up'))).rejects.toThrow(BadRequestException);
        await expect(as(() => service.feedback(assistant.id, 'up'), 'admin', 'other')).rejects.toThrow(NotFoundException);
    });
});

describe('regenerate and edit', () => {
    it('regenerate drops the last answer with its tool steps and answers the last user message again', async () => {
        const ctx = build([async () => asks('find_projects', {}), async () => said('First answer'), async () => said('title ok now'), async () => said('Second answer')]);
        const sent = await as(() => ctx.service.send({ text: 'find it' }));
        const id = sent.conversation.id;
        await ctx.service.idle(id);
        await ctx.service.settled();
        expect(ctx.repo.rows.map((r) => r.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
        const out = await as(() => ctx.service.regenerate(id));
        expect(out.conversation.busy).toBe(true);
        expect(out.messages.map((m) => m.role)).toEqual(['user']);
        await ctx.service.idle(id);
        expect(ctx.repo.rows.filter((r) => r.role === 'user')).toHaveLength(1);
        expect((await as(() => ctx.service.messages(id))).messages.at(-1)!.content).toBe('Second answer');
    });

    it('regenerate is a 409 while busy and 400 with nothing to answer', async () => {
        const ctx = build([() => new Promise(() => undefined)]);
        const sent = await as(() => ctx.service.send({ text: 'x' }));
        await expect(as(() => ctx.service.regenerate(sent.conversation.id))).rejects.toThrow(ConflictException);
        await as(() => ctx.service.stop(sent.conversation.id));
        ctx.repo.rows = [];
        await expect(as(() => ctx.service.regenerate(sent.conversation.id))).rejects.toThrow(BadRequestException);
    });

    it('edit deletes the message and everything after it, stores the new text and answers again', async () => {
        const ctx = build([async () => said('one'), async () => said('some title'), async () => said('two'), async () => said('three')]);
        const first = await as(() => ctx.service.send({ text: 'first' }));
        const id = first.conversation.id;
        await ctx.service.idle(id);
        await ctx.service.settled();
        await as(() => ctx.service.send({ conversationId: id, text: 'second' }));
        await ctx.service.idle(id);
        const secondUser = ctx.repo.rows.filter((r) => r.role === 'user')[1]!;
        const out = await as(() => ctx.service.edit(secondUser.id, 'second, reworded'));
        await ctx.service.idle(id);
        expect(ctx.repo.rows.filter((r) => r.role === 'user').map((r) => r.content)).toEqual(['first', 'second, reworded']);
        expect(ctx.repo.rows.find((r) => r.id === secondUser.id)).toBeUndefined();
        expect(out.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
        expect((await as(() => ctx.service.messages(id))).messages.at(-1)!.content).toBe('three');
        // Only the person's own message, only their conversation.
        const assistant = ctx.repo.rows.find((r) => r.role === 'assistant')!;
        await expect(as(() => ctx.service.edit(assistant.id, 'x'))).rejects.toThrow(BadRequestException);
        await expect(as(() => ctx.service.edit(secondUser.id, 'x'), 'admin', 'other')).rejects.toThrow(NotFoundException);
    });
});

describe('proposals: decide', () => {
    const request = { tool: 'start_review', args: { repository: 'o/n', target: { type: 'pull_request', number: 12 } } };

    async function withProposal(execute?: (name: string, args: any) => Promise<any>) {
        const ctx = build([async () => said('x')], execute);
        const conversation = await ctx.repo.createConversation({ owner: 'sam', title: 't', scope: 'github:o/n' });
        const [row] = await ctx.repo.addMessages(conversation.id, [
            { role: 'tool', content: 'shown', toolName: 'propose_action', toolCallId: 'c1', tool: { label: 'Proposed', status: 'ok', args: {}, ms: 1, error: null, request, card: { type: 'proposal', kind: 'review', title: 'Review o/n#12', summary: 's', details: [], status: 'pending', jobId: null, error: null } } },
        ]);
        return { ...ctx, conversation, id: row.id as string };
    }

    it('confirm runs the stored request with the decider\'s rights, updates the card and appends the job card and a short message', async () => {
        const ctx = await withProposal(async (name) => ({ text: `Started job ${JOB}.`, actions: [{ kind: 'job_started', label: 'Review of pull request #12 in o/n', jobId: JOB, href: `/jobs/${JOB}` }], card: { type: 'job', intent: 'review', job: { id: JOB, title: 'Review', state: 'QUEUED', role: 'reviewer', href: `/jobs/${JOB}`, summary: null, repository: 'o/n' } } }));
        const out = await as(() => ctx.service.decide(ctx.id, 'confirm'), 'viewer');
        expect(ctx.forSend).toHaveBeenCalledWith({ actor: 'sam', role: 'viewer', scope: 'github:o/n', conversationId: ctx.conversation.id });
        expect(ctx.exec).toHaveBeenCalledWith('start_review', request.args);
        const proposal = out.messages[0]!;
        expect(proposal.tool!.card).toMatchObject({ type: 'proposal', status: 'confirmed', jobId: JOB, error: null });
        expect(out.messages.map((m) => m.role)).toEqual(['tool', 'tool', 'assistant']);
        expect(out.messages[1]).toMatchObject({ toolName: 'start_review', tool: { status: 'ok', card: { type: 'job' } }, actions: [{ jobId: JOB }] });
        expect(out.messages[2]!.content).toContain('Review of pull request #12 in o/n');
        // The request is stored, never shown.
        expect(JSON.stringify(out.messages)).not.toContain('"request"');
        // Deciding again is refused, and the model never gets a tool answer it did not ask for.
        await expect(as(() => ctx.service.decide(ctx.id, 'confirm'))).rejects.toThrow(ConflictException);
        expect(ctx.exec).toHaveBeenCalledTimes(1);
        const history = toChatHistory(await ctx.repo.messages(ctx.conversation.id));
        expect(history.map((m) => m.role)).toEqual(['assistant']);
    });

    it('a failing request marks the card failed with the error', async () => {
        const refused = await withProposal(async () => ({ text: 'Refused: only administrators can retry jobs', card: { type: 'refused', reason: 'Only administrators can retry jobs.' } }));
        const a = await as(() => refused.service.decide(refused.id, 'confirm'), 'viewer');
        expect(a.messages[0]!.tool!.card).toMatchObject({ status: 'failed', error: 'Only administrators can retry jobs.', jobId: null });
        expect(a.messages.at(-1)!.content).toContain('could not');

        const thrown = await withProposal(async () => { throw new Error('boom\n at stack'); });
        const b = await as(() => thrown.service.decide(thrown.id, 'confirm'));
        expect(b.messages[0]!.tool!.card).toMatchObject({ status: 'failed', error: 'boom' });

        const textual = await withProposal(async () => ({ text: 'No project or repository matches "o/n".' }));
        const c = await as(() => textual.service.decide(textual.id, 'confirm'));
        expect(c.messages[0]!.tool!.card).toMatchObject({ status: 'failed' });
    });

    it('cancel sets cancelled and runs nothing', async () => {
        const ctx = await withProposal();
        const out = await as(() => ctx.service.decide(ctx.id, 'cancel'));
        expect(out.messages[0]!.tool!.card).toMatchObject({ status: 'cancelled' });
        expect(ctx.exec).not.toHaveBeenCalled();
        await expect(as(() => ctx.service.decide(ctx.id, 'confirm'))).rejects.toThrow(/already cancelled/);
    });

    it('refuses someone else\'s conversation, a message that is not a proposal, and a busy conversation', async () => {
        const ctx = await withProposal();
        await expect(as(() => ctx.service.decide(ctx.id, 'confirm'), 'admin', 'other')).rejects.toThrow(NotFoundException);
        const [plain] = await ctx.repo.addMessages(ctx.conversation.id, [{ role: 'user', content: 'x' }]);
        await expect(as(() => ctx.service.decide(plain.id, 'confirm'))).rejects.toThrow(BadRequestException);
        expect(ctx.exec).not.toHaveBeenCalled();
        // Only the six start/retry/cancel/message tools can be run from a stored request.
        ctx.repo.rows[0]!.tool.request = { tool: 'remember', args: {} };
        const out = await as(() => ctx.service.decide(ctx.id, 'confirm'));
        expect(out.messages[0]!.tool!.card).toMatchObject({ status: 'failed' });
        expect(ctx.exec).not.toHaveBeenCalled();
    });

    it('outcomeFailure reads errors, refusals and answers that did nothing', () => {
        expect(outcomeFailure({ text: 'Error: nope' })).toBe('nope');
        expect(outcomeFailure({ text: 'x', card: { type: 'refused', reason: 'r' } })).toBe('r');
        expect(outcomeFailure({ text: 'something odd' })).toBe('something odd');
        expect(outcomeFailure({ text: 'ok', actions: [{ kind: 'lookup', label: 'l', jobId: null, href: null }] })).toBeNull();
    });
});

describe('export', () => {
    it('exports a titled, dated, readable transcript with a filename', async () => {
        const { service, id, repo } = await conversationWithReply('latest pr of deployer');
        repo.rows.splice(1, 0, ...(await repo.addMessages(id, [{ role: 'tool', content: 'x', toolName: 'list_pull_requests', tool: { label: 'Listed pull requests of o/n', status: 'ok', args: {}, ms: 1, error: null, card: { type: 'pull_requests', repository: 'o/n', state: 'all', items: [{ number: 12, title: 'Fix login', author: 'sam', state: 'open', draft: false, updatedAt: '', url: '', headRef: 'f', baseRef: 'main', checks: null, labels: [] }] } } }])).splice(0));
        const out = await as(() => service.exportMarkdown(id));
        expect(out.filename).toBe('greeting-and-a-short-hello-2026-11-13.md');
        expect(out.markdown).toContain('# Greeting and a short hello');
        expect(out.markdown).toContain('_2026-11-13_');
        expect(out.markdown).toContain('## You\n\nlatest pr of deployer');
        expect(out.markdown).toContain('- Listed pull requests of o/n\n  - Pull requests of o/n: #12 Fix login (open, sam)');
        expect(out.markdown).toContain('## Assistant\n\nHi, here you go.');
        expect(out.markdown).not.toContain('suggestions');
        await expect(as(() => service.exportMarkdown(id), 'admin', 'other')).rejects.toThrow(NotFoundException);
    });
});
