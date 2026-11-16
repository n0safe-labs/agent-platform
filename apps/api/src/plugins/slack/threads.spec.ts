import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { SlackClient } from './slack.client';
import { SlackThreadsController } from './slack-threads.controller';
import { SLACK_MESSAGES_KEY } from './slack.plugin';

const posted = [{ channel: 'C1', ts: '1700000000.000100', title: 'Job job-1 finished', jobId: 'job-1', at: '2026-11-10T10:00:00.000Z' }];

function fakeSlack() {
    const calls: Array<{ path: string; body: Record<string, unknown>; auth: string | null }> = [];
    const fetchImpl = (async (input: string, init: RequestInit = {}) => {
        const url = new URL(String(input));
        const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        const auth = (init.headers as Record<string, string> | undefined)?.authorization ?? null;
        calls.push({ path: url.pathname, body, auth });
        if (url.pathname === '/api/chat.postMessage') return new Response(JSON.stringify({ ok: true, ts: body.thread_ts ? '1700000000.000200' : '1700000000.000100' }), { headers: { 'content-type': 'application/json' } });
        if (url.pathname === '/api/conversations.replies') {
            return new Response(JSON.stringify({ ok: true, messages: [{ ts: '1700000000.000100', user: 'U1', text: 'parent' }, { ts: '1700000000.000200', bot_id: 'B1', text: 'done' }] }), { headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: false, error: 'unknown_method' }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
}

function controller(token: string | null) {
    const slack = fakeSlack();
    const ctx = {
        fetch: slack.fetchImpl,
        secret: (key: string) => (key === 'botToken' ? token : null),
        config: { channel: 'C1' },
        store: { get: async (key: string) => (key === SLACK_MESSAGES_KEY ? posted : null), set: async () => undefined },
        logger: { warn: () => undefined },
    };
    const registry = { isEnabled: async () => true, context: async () => ctx };
    return { controller: new SlackThreadsController(registry as never), slack };
}

describe('Slack threads', () => {
    it('posts a message and returns its timestamp, and replies in its thread', async () => {
        const slack = fakeSlack();
        const client = new SlackClient(slack.fetchImpl);
        const message = await client.postMessage('xoxb-token', 'C1', 'job done');
        expect(message.ts).toBe('1700000000.000100');
        expect(slack.calls[0]).toMatchObject({ path: '/api/chat.postMessage', body: { channel: 'C1', text: 'job done' }, auth: 'Bearer xoxb-token' });
        await client.reply('xoxb-token', 'C1', message.ts, 'thanks');
        expect(slack.calls[1]?.body).toMatchObject({ channel: 'C1', thread_ts: '1700000000.000100', text: 'thanks' });
        const replies = await client.replies('xoxb-token', 'C1', message.ts);
        expect(replies.map((reply) => reply.text)).toEqual(['parent', 'done']);
        expect(slack.calls[2]?.body).toMatchObject({ channel: 'C1', ts: '1700000000.000100' });
    });

    it('lists the posted messages, reads a thread and replies through the routes', async () => {
        const { controller: routes, slack } = controller('xoxb-token');
        expect(await routes.messages()).toMatchObject({ ok: true, configured: true, channel: 'C1', messages: posted });
        const thread = await routes.thread('C1', '1700000000.000100');
        expect(thread).toMatchObject({ ok: true, messages: [{ user: 'U1', bot: false, text: 'parent' }, { bot: true, text: 'done' }] });
        expect(await routes.reply({ channel: 'C1', ts: '1700000000.000100', text: 'thanks' })).toMatchObject({ ok: true, threadTs: '1700000000.000100' });
        expect(slack.calls.at(-1)?.body).toMatchObject({ thread_ts: '1700000000.000100', text: 'thanks' });
    });

    it('says what to configure instead of failing obscurely', async () => {
        const { controller: routes } = controller(null);
        await expect(routes.thread('C1', '1700000000.000100')).rejects.toBeInstanceOf(BadRequestException);
        await expect(routes.reply({ channel: 'C1', ts: '1700000000.000100', text: 'hi' })).rejects.toBeInstanceOf(BadRequestException);
        const { controller: empty } = controller('xoxb-token');
        await expect(empty.thread('', '')).rejects.toBeInstanceOf(BadRequestException);
        await expect(empty.reply({ channel: 'C1', ts: '1700000000.000100', text: ' ' })).rejects.toBeInstanceOf(BadRequestException);
    });
});
