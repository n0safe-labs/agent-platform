import { describe, expect, it } from 'vitest';
import type { PluginHttpRequest } from '@agent-platform/plugin-sdk';
import { GitlabPlatformPlugin } from './gitlab.plugin';

const creds = { baseUrl: 'https://gl.test', token: 'glpat-secret-token-value', webhookSecret: 'whsec-1234567890' };
const principal = { login: 'ada', role: 'admin' as const, kind: 'user' as const };
const request = (path: string, query: Record<string, string> = {}, method = 'GET'): PluginHttpRequest => ({ method, path, query, headers: {}, cookies: {}, principal });

function setup(routes: Record<string, (url: URL) => unknown>, stored: unknown = creds) {
    const calls: Array<{ method: string; path: string; auth: string | null }> = [];
    const fetchImpl = (async (input: string, init: RequestInit = {}) => {
        const url = new URL(input);
        const path = url.pathname.replace('/api/v4', '');
        calls.push({ method: init.method ?? 'GET', path: path + url.search, auth: (init.headers as Record<string, string> | undefined)?.['private-token'] ?? null });
        const handler = routes[`${init.method ?? 'GET'} ${path}`] ?? routes[`GET ${path}`];
        if (!handler) return new Response('not found', { status: 404 });
        return new Response(JSON.stringify(handler(url)), { headers: { 'content-type': 'application/json' } });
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
    return { plugin: new GitlabPlatformPlugin(registry as never), ctx: ctx as never, calls };
}

describe('GitLab pipelines route', () => {
    it('lists recent pipelines with status, ref and duration', async () => {
        const { plugin, ctx, calls } = setup({
            'GET /projects/grp%2Fapp/pipelines': () => [
                { id: 9, status: 'success', ref: 'main', sha: 'abc', duration: 42, created_at: '2026-11-01T10:00:00Z', user: { username: 'ada' }, web_url: 'https://gl.test/grp/app/-/pipelines/9' },
            ],
        });
        const result = await plugin.handleHttp(ctx, request('pipelines', { scope: 'grp/app', limit: '5' }));
        expect(result).toMatchObject({ type: 'json', body: { ok: true, pipelines: [{ id: 9, status: 'success', ref: 'main', duration: 42, author: 'ada' }] } });
        expect(calls[0]?.path).toContain('/projects/grp%2Fapp/pipelines?per_page=5&order_by=id&sort=desc');
        expect(calls[0]?.auth).toBe(creds.token);
    });

    it('lists a pipeline\'s jobs with a raw log link', async () => {
        const { plugin, ctx } = setup({
            'GET /projects/grp%2Fapp/pipelines/9/jobs': () => [
                { id: 71, name: 'test', stage: 'test', status: 'failed', duration: 12, web_url: 'https://gl.test/grp/app/-/jobs/71', failure_reason: 'script_failure' },
            ],
        });
        const result = await plugin.handleHttp(ctx, request('pipelines/9/jobs', { scope: 'grp/app' }));
        expect(result).toMatchObject({
            type: 'json',
            body: { ok: true, pipelineId: 9, jobs: [{ id: 71, name: 'test', status: 'failed', logUrl: 'https://gl.test/grp/app/-/jobs/71/raw', failureReason: 'script_failure' }] },
        });
    });

    it('says when GitLab is not connected, and refuses an anonymous reader', async () => {
        const { plugin, ctx } = setup({}, null);
        expect(await plugin.handleHttp(ctx, { ...request('pipelines', { scope: 'grp/app' }), principal: null })).toMatchObject({ status: 401 });
        const notConnected = await plugin.handleHttp(ctx, request('pipelines', { scope: 'grp/app' }));
        expect(notConnected).toMatchObject({ status: 400, body: { ok: false, message: expect.stringContaining('not connected') } });
    });

    it('requires a project and a real pipeline id', async () => {
        const { plugin, ctx } = setup({});
        expect(await plugin.handleHttp(ctx, request('pipelines'))).toMatchObject({ status: 400 });
        expect(await plugin.handleHttp(ctx, request('pipelines/not-a-number/jobs', { scope: 'grp/app' }))).toMatchObject({ status: 404 });
    });
});
