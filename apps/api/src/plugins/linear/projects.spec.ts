import { describe, expect, it } from 'vitest';
import type { PluginHttpRequest } from '@agent-platform/plugin-sdk';
import { LinearPlatformPlugin } from './linear.plugin';

const creds = { apiKey: 'lin_api_secret_key', webhookSecret: 'linear-webhook-secret' };
const principal = { login: 'ada', role: 'admin' as const, kind: 'user' as const };
const request = (path: string, query: Record<string, string> = {}, method = 'GET', who = principal): PluginHttpRequest => ({ method, path, query, headers: {}, cookies: {}, principal: who });

function setup(stored: unknown = creds) {
    const queries: Array<{ query: string; variables: Record<string, unknown> }> = [];
    const fetchImpl = (async (_input: string, init: RequestInit = {}) => {
        const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
        queries.push(body);
        const data = body.query.includes('projects(first')
            ? { projects: { nodes: [{ id: 'p1', name: 'Checkout', url: 'https://linear.app/acme/project/p1', state: 'started', progress: 0.4 }] } }
            : body.query.includes('teams(first: 1')
              ? { teams: { nodes: [{ cycles: { nodes: [{ id: 'c1', name: 'Cycle 3', number: 3, startsAt: '2026-11-01', endsAt: '2026-11-14', progress: 0.5 }] } }] } }
              : { issues: { nodes: [{ id: 'i1', identifier: 'ENG-42', title: 'Checkout hangs', description: null, url: 'https://linear.app/acme/issue/ENG-42', updatedAt: '2026-11-10T10:00:00Z', createdAt: '2026-11-01T10:00:00Z', team: { key: 'ENG', name: 'Engineering' }, state: { name: 'In progress' }, labels: { nodes: [] }, assignee: { id: 'u1', name: 'Ada' }, creator: { id: 'u2', name: 'Grace' } }] } };
        return new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const kv = new Map<string, unknown>(stored ? [['credentials', stored]] : []);
    const ctx = {
        fetch: fetchImpl,
        store: { get: async (key: string) => kv.get(key) ?? null, set: async (key: string, value: unknown) => void kv.set(key, value) },
        logger: { warn: () => undefined },
        notify: () => undefined,
        urls: { api: 'http://api', web: 'http://web', publicApi: 'https://hooks.example.com' },
    };
    const registry = { context: async () => ctx, register: () => undefined };
    return { plugin: new LinearPlatformPlugin(registry as never), ctx: ctx as never, queries };
}

describe('Linear projects and cycles routes', () => {
    it('lists projects, cycles and filtered issues', async () => {
        const { plugin, ctx, queries } = setup();
        expect(await plugin.handleHttp(ctx, request('projects'))).toMatchObject({ body: { ok: true, projects: [{ id: 'p1', name: 'Checkout' }] } });
        expect(await plugin.handleHttp(ctx, request('cycles', { team: 'ENG' }))).toMatchObject({ body: { ok: true, team: 'ENG', cycles: [{ id: 'c1', name: 'Cycle 3', number: 3 }] } });
        const issues = await plugin.handleHttp(ctx, request('issues', { team: 'ENG', cycle: 'c1', project: 'p1' }));
        expect(issues).toMatchObject({ body: { ok: true, issues: [{ identifier: 'ENG-42', title: 'Checkout hangs', state: 'In progress' }] } });
        const filter = queries.at(-1);
        expect(filter?.variables).toMatchObject({ team: 'ENG', cycle: 'c1', project: 'p1' });
        expect(filter?.query).toContain('cycle: { id: { eq: $cycle } }');
        expect(filter?.query).toContain('project: { id: { eq: $project } }');
    });

    it('requires a team for cycles, and says when Linear is not connected', async () => {
        const { plugin, ctx } = setup();
        expect(await plugin.handleHttp(ctx, request('cycles'))).toMatchObject({ status: 400 });
        expect(await plugin.handleHttp(ctx, request('issues', {}, 'POST'))).toMatchObject({ status: 404 });

        const offline = setup(null);
        expect(await offline.plugin.handleHttp(offline.ctx, request('projects'))).toMatchObject({ status: 400, body: { ok: false, message: expect.stringContaining('not connected') } });
        expect(await offline.plugin.handleHttp(offline.ctx, { ...request('projects'), principal: null })).toMatchObject({ status: 401 });
    });
});
