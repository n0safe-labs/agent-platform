import { describe, expect, it } from 'vitest';
import type { PluginHttpRequest } from '@agent-platform/plugin-sdk';
import { JiraPlatformPlugin } from './jira.plugin';

const creds = { siteUrl: 'https://acme.atlassian.net', email: 'bot@acme.com', apiToken: 'tok', webhookSecret: 'a-very-long-random-secret' };
const admin = { login: 'ada', role: 'admin' as const, kind: 'user' as const };
const request = (path: string, query: Record<string, string> = {}, method = 'GET', principal: PluginHttpRequest['principal'] = admin): PluginHttpRequest => ({ method, path, query, headers: {}, cookies: {}, principal });

function setup(routes: Record<string, (url: URL, body: any) => unknown>, stored: unknown = creds) {
    const calls: Array<{ method: string; path: string; body: any }> = [];
    const fetchImpl = (async (input: string, init: RequestInit = {}) => {
        const url = new URL(input);
        const method = init.method ?? 'GET';
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method, path: url.pathname + url.search, body });
        const handler = routes[`${method} ${url.pathname}`];
        if (!handler) return new Response(JSON.stringify({ errorMessages: ['no route'] }), { status: 404 });
        return new Response(JSON.stringify(handler(url, body)), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const kv = new Map<string, unknown>(stored ? [['credentials', stored]] : []);
    const ctx = {
        fetch: fetchImpl,
        store: { get: async (key: string) => kv.get(key) ?? null, set: async (key: string, value: unknown) => void kv.set(key, value) },
        logger: { warn: () => undefined },
        notify: () => undefined,
        urls: { api: 'http://api', web: 'http://web', publicApi: 'https://hooks.example.com' },
    };
    const registry = { context: async () => ctx, register: () => undefined, get: () => undefined };
    return { plugin: new JiraPlatformPlugin(registry as never), ctx: ctx as never, calls };
}

describe('Jira boards and sprints routes', () => {
    it('lists the boards of a project and their sprints', async () => {
        const { plugin, ctx } = setup({
            'GET /rest/agile/1.0/board': () => ({ values: [{ id: 7, name: 'Portal board' }] }),
            'GET /rest/agile/1.0/board/7/sprint': () => ({ values: [{ id: 30, name: 'Sprint 14', state: 'active', startDate: '2026-11-01', endDate: '2026-11-14' }] }),
        });
        expect(await plugin.handleHttp(ctx, request('boards', { scope: 'PROJ' }))).toMatchObject({ body: { ok: true, boards: [{ id: 7, name: 'Portal board' }] } });
        expect(await plugin.handleHttp(ctx, request('sprints', { board: '7' }))).toMatchObject({
            body: { ok: true, board: 7, sprints: [{ id: 30, name: 'Sprint 14', state: 'active' }] },
        });
    });

    it('moves an issue into a sprint, and only for an administrator', async () => {
        const { plugin, ctx, calls } = setup({
            'POST /rest/agile/1.0/sprint/30/issue': () => ({ accepted: true }),
        });
        const moved = await plugin.handleHttp(ctx, request('sprints/move', { scope: 'PROJ', number: '12', sprint: '30' }, 'POST'));
        expect(moved).toMatchObject({ body: { ok: true, scope: 'PROJ', number: 12, sprint: 30, url: 'https://acme.atlassian.net/browse/PROJ-12' } });
        expect(calls[0]?.body).toEqual({ issues: ['PROJ-12'] });
        const refused = await plugin.handleHttp(ctx, request('sprints/move', { scope: 'PROJ', number: '12', sprint: '30' }, 'POST', { login: 'viewer', role: 'viewer', kind: 'user' }));
        expect(refused).toMatchObject({ status: 403 });
        expect(await plugin.handleHttp(ctx, request('sprints/move', { scope: 'PROJ' }, 'POST'))).toMatchObject({ status: 400 });
    });

    it('answers "not connected" instead of a 500, and refuses an anonymous reader', async () => {
        const { plugin, ctx } = setup({}, null);
        expect(await plugin.handleHttp(ctx, { ...request('boards'), principal: null })).toMatchObject({ status: 401 });
        expect(await plugin.handleHttp(ctx, request('boards'))).toMatchObject({ status: 400, body: { ok: false, message: expect.stringContaining('not connected') } });
        expect(await plugin.handleHttp(ctx, request('board'))).toMatchObject({ status: 404 });
        expect(await plugin.handleHttp(ctx, request('sprints', { board: 'x' }))).toMatchObject({ status: 400 });
    });
});
