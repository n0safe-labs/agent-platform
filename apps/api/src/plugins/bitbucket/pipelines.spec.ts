import { describe, expect, it } from 'vitest';
import type { PluginHttpRequest } from '@agent-platform/plugin-sdk';
import { BitbucketPlatformPlugin } from './bitbucket.plugin';

const creds = { workspace: 'acme', email: 'bot@acme.com', apiToken: 'app-password', webhookSecret: 'a-very-long-random-secret' };
const principal = { login: 'ada', role: 'admin' as const, kind: 'user' as const };
const request = (path: string, query: Record<string, string> = {}): PluginHttpRequest => ({ method: 'GET', path, query, headers: {}, cookies: {}, principal });

function setup(routes: Record<string, (url: URL) => unknown>, stored: unknown = creds) {
    const calls: Array<{ path: string; auth: string | null }> = [];
    const fetchImpl = (async (input: string, init: RequestInit = {}) => {
        const url = new URL(input);
        calls.push({ path: url.pathname + url.search, auth: (init.headers as Record<string, string> | undefined)?.authorization ?? null });
        const handler = routes[url.pathname];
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
    return { plugin: new BitbucketPlatformPlugin(registry as never), ctx: ctx as never, calls };
}

describe('Bitbucket pipelines routes', () => {
    it('lists pipeline runs with their state, ref and duration', async () => {
        const { plugin, ctx, calls } = setup({
            '/2.0/repositories/acme/app/pipelines/': () => ({
                values: [{ uuid: '{run-1}', build_number: 12, state: { name: 'COMPLETED', result: { name: 'FAILED' } }, target: { ref_name: 'main', commit: { hash: 'abcdef123456' } }, created_on: '2026-11-10T10:00:00Z', duration_in_seconds: 95 }],
            }),
        });
        const result = await plugin.handleHttp(ctx, request('pipelines', { scope: 'acme/app', limit: '5' }));
        expect(result).toMatchObject({
            body: { ok: true, pipelines: [{ buildNumber: 12, status: 'COMPLETED', result: 'FAILED', ref: 'main', duration: 95, url: 'https://bitbucket.org/acme/app/pipelines/results/12' }] },
        });
        expect(calls[0]?.path).toContain('sort=-created_on');
        expect(calls[0]?.auth).toMatch(/^Basic /);
    });

    it('lists the steps of one run', async () => {
        const { plugin, ctx } = setup({
            '/2.0/repositories/acme/app/pipelines/%7Brun-1%7D/steps/': () => ({
                values: [{ uuid: '{step-1}', name: 'Build', state: { name: 'COMPLETED', result: { name: 'SUCCESSFUL' } }, duration_in_seconds: 20 }],
            }),
        });
        const result = await plugin.handleHttp(ctx, request('pipelines/%7Brun-1%7D/steps', { scope: 'acme/app' }));
        expect(result).toMatchObject({ body: { ok: true, steps: [{ name: 'Build', status: 'COMPLETED', result: 'SUCCESSFUL', duration: 20 }] } });
    });

    it('requires a repository and says when Bitbucket is not connected', async () => {
        const { plugin, ctx } = setup({});
        expect(await plugin.handleHttp(ctx, request('pipelines'))).toMatchObject({ status: 400 });
        const offline = setup({}, null);
        expect(await offline.plugin.handleHttp(offline.ctx, request('pipelines', { scope: 'acme/app' }))).toMatchObject({ status: 400, body: { ok: false, message: expect.stringContaining('not connected') } });
    });
});
