import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { ChatResult } from '@agent-platform/plugin-sdk';
import { runWithPrincipal } from '@/core/auth/principal';
import { AssistantService, messageView } from './assistant.service';

type Row = Record<string, any>;

class FakeRepo {
    conversations: Row[] = [];
    rows: Row[] = [];
    private n = 0;
    async createConversation(v: { owner: string; title: string; scope: string | null }) {
        const row = { id: `00000000-0000-0000-0000-00000000000${this.conversations.length + 1}`, ...v, createdAt: new Date(), updatedAt: new Date() };
        this.conversations.push(row);
        return row as any;
    }
    async findOwned(id: string, owner: string) {
        return (this.conversations.find((c) => c.id === id && c.owner === owner) ?? null) as any;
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
        const out = messages.map((m) => ({ id: `m${++this.n}`, conversationId, toolName: null, toolCallId: null, toolCalls: null, tool: null, actions: [], createdAt: new Date(1_000 + this.n), ...m }));
        this.rows.push(...out);
        return out as any;
    }
    async finishTool(id: string, v: Row) {
        Object.assign(this.rows.find((r) => r.id === id)!, v);
    }
    async closeRunning() {
        for (const r of this.rows) if (r.role === 'tool' && r.tool?.status === 'running') r.tool = { ...r.tool, status: 'error', error: 'Interrupted before it finished.' };
    }
    async listOwned() {
        return this.conversations.map((c) => ({ ...c, messageCount: 0 }));
    }
    async remove() {
        return true;
    }
    async findMessageOwned(messageId: string, owner: string) {
        const message = this.rows.find((row) => row.id === messageId);
        const conversation = message ? this.conversations.find((entry) => entry.id === message.conversationId && entry.owner === owner) : null;
        return message && conversation ? { message, conversation } : null;
    }
    async branch(messageId: string, owner: string, title?: string) {
        const found = await this.findMessageOwned(messageId, owner);
        if (!found) return null;
        const conversation = await this.createConversation({ owner, title: title ?? `${found.conversation.title} (branch)`, scope: found.conversation.scope });
        const rows = this.rows.filter((row) => row.conversationId === found.conversation.id);
        const at = rows.findIndex((row) => row.id === messageId);
        await this.addMessages(conversation.id, rows.slice(0, at + 1).map(({ id: _id, conversationId: _conversationId, ...row }) => row));
        return await this.thread(conversation.id, owner);
    }
}

function build(script: Array<() => Promise<ChatResult>>, toolRun: (name: string) => Promise<any> = async () => ({ text: 'ok' })) {
    const repo = new FakeRepo();
    const plugin = {
        manifest: { id: 'fake', name: 'Fake' },
        check: async () => ({ ready: true }),
        chat: async () => script.shift()!(),
    };
    const registry = { list: () => [{ plugin }], isEnabled: async () => true, agentProvider: async () => ({ plugin, ctx: { config: { defaultModel: 'm' } } }) };
    const tools = { forSend: () => ({ definitions: [{ name: 'find_projects', description: '', parameters: { type: 'object' } }], execute: toolRun }) };
    const settings = { getValue: async () => '' };
    const service = new AssistantService(registry as any, tools as any, repo as any, settings as any, {} as any);
    return { service, repo };
}

const asUser = <T>(fn: () => T): T => runWithPrincipal({ kind: 'user', login: 'sam', role: 'admin' }, fn);
const calls = (): ChatResult => ({ message: { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'find_projects', arguments: '{"query":"deployer"}' }] } });
const said = (content: string): ChatResult => ({ message: { role: 'assistant', content } });

describe('assistant service: background runs', () => {
    it('send returns at once with the person\'s message and busy true, then the run fills the thread', async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const { service, repo } = build([async () => calls(), async () => said('Done')], async () => {
            await gate;
            return { text: 'found', card: { type: 'refused', reason: 'r' } };
        });
        const sent = await asUser(() => service.send({ text: 'find deployer' }));
        expect(sent.conversation.busy).toBe(true);
        expect(sent.messages).toHaveLength(1);
        expect(sent.messages[0]).toMatchObject({ role: 'user', content: 'find deployer', tool: null });
        const id = sent.conversation.id;

        // The tool row is visible as running while the tool works.
        await new Promise((resolve) => setTimeout(resolve, 20));
        const mid = await asUser(() => service.messages(id));
        expect(mid.conversation.busy).toBe(true);
        expect(mid.messages.map((m) => `${m.role}${m.tool ? `:${m.tool.status}` : ''}`)).toEqual(['user', 'tool:running']);
        expect(mid.messages[1]!.tool).toMatchObject({ name: 'find_projects', label: 'Looking up projects matching “deployer”', args: { query: 'deployer' }, card: null });

        release();
        await service.idle(id);
        const end = await asUser(() => service.messages(id));
        expect(end.conversation.busy).toBe(false);
        expect(end.messages.map((m) => `${m.role}${m.tool ? `:${m.tool.status}` : ''}`)).toEqual(['user', 'tool:ok', 'assistant']);
        expect(end.messages[1]!.tool).toMatchObject({ status: 'ok', card: { type: 'refused' }, label: 'Looked up projects matching “deployer”' });
        expect(end.messages[2]!.content).toBe('Done');
        expect(repo.rows.map((r) => r.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    });

    it('a second send while busy is a 409 with a clear message', async () => {
        const { service } = build([() => new Promise(() => undefined)]);
        const sent = await asUser(() => service.send({ text: 'one' }));
        await expect(asUser(() => service.send({ conversationId: sent.conversation.id, text: 'two' }))).rejects.toThrow(ConflictException);
        await expect(asUser(() => service.send({ conversationId: sent.conversation.id, text: 'two' }))).rejects.toThrow(/still working/);
        await asUser(() => service.stop(sent.conversation.id));
    });

    it('stop aborts the run, stores "Stopped." and closes the running tool row', async () => {
        const { service } = build([async () => calls()], () => new Promise(() => undefined));
        const sent = await asUser(() => service.send({ text: 'go' }));
        const id = sent.conversation.id;
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(await asUser(() => service.stop(id))).toBe(true);
        const after = await asUser(() => service.messages(id));
        expect(after.conversation.busy).toBe(false);
        expect(after.messages.map((m) => `${m.role}${m.tool ? `:${m.tool.status}` : ''}`)).toEqual(['user', 'tool:error', 'assistant']);
        expect(after.messages.at(-1)!.content).toBe('Stopped.');
        expect(await asUser(() => service.stop(id))).toBe(false);
    });

    it('a provider failure becomes an assistant message without a stack', async () => {
        const { service } = build([async () => { throw new Error('upstream 500\n    at secret/file.ts:1'); }]);
        const sent = await asUser(() => service.send({ text: 'hi' }));
        await service.idle(sent.conversation.id);
        const out = await asUser(() => service.messages(sent.conversation.id));
        expect(out.messages.at(-1)!.content).toContain('I could not finish: upstream 500');
        expect(out.messages.at(-1)!.content).not.toContain('secret/file.ts');
    });

    it('branches a conversation up to one of the person\'s messages', async () => {
        const { service, repo } = build([]);
        const conversation = await asUser(() => repo.createConversation({ owner: 'sam', title: 'Original', scope: 'github:a/b' }));
        const [first] = await repo.addMessages(conversation.id, [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'answer' }]);
        await repo.addMessages(conversation.id, [{ role: 'user', content: 'after' }]);
        const out = await asUser(() => service.branch(first!.id, 'Kept so far'));
        expect(out.conversation.title).toBe('Kept so far');
        expect(out.messages.map((m) => m.content)).toEqual(['first']);
    });

    it('conversations report busy and old tool rows without a stored tool still map', async () => {
        const { service } = build([() => new Promise(() => undefined)]);
        const sent = await asUser(() => service.send({ text: 'x' }));
        expect((await asUser(() => service.conversations()))[0]!.busy).toBe(true);
        await asUser(() => service.stop(sent.conversation.id));
        const legacy = messageView({ id: 'a', conversationId: 'b', role: 'tool', content: 'Found 2 projects\nmore', toolName: 'find_projects', toolCallId: 'c', toolCalls: null, tool: null, actions: [], createdAt: new Date() } as any);
        expect(legacy.tool).toMatchObject({ name: 'find_projects', status: 'ok', label: 'Found 2 projects', card: null });
    });
});
