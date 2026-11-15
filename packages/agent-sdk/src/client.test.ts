import { describe, expect, test } from 'bun:test';
import { AgentSdk } from './client';
import { AgentApiError } from './errors';

describe('AgentSdk', () => {
    test('builds the route URL, sends auth and parses JSON', async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const sdk = new AgentSdk({
            baseUrl: 'http://localhost:9005/api/',
            token: 'tok',
            fetch: async (input, init) => {
                calls.push({ url: String(input), init: init ?? {} });
                return new Response(JSON.stringify({ jobs: [], total: 0, limit: 5, offset: 0, hasMore: false }), { status: 200 });
            },
        });

        const result = await sdk.jobs.list({ state: 'RUNNING', limit: 5 });
        expect(result.total).toBe(0);
        const call = calls[0]!;
        const url = new URL(call.url);
        expect(url.pathname).toBe('/api/agent-jobs/list');
        expect(url.searchParams.get('state')).toBe('RUNNING');
        expect(url.searchParams.get('limit')).toBe('5');
        expect((call.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
        expect(call.init.method).toBe('GET');
    });

    test('sends JSON bodies on commands', async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const sdk = new AgentSdk({
            baseUrl: 'http://localhost:9005',
            cookie: 'session=abc',
            fetch: async (input, init) => {
                calls.push({ url: String(input), init: init ?? {} });
                return new Response(JSON.stringify({ job: { id: 'j1', state: 'QUEUED' } }), { status: 200 });
            },
        });

        await sdk.jobs.setPriority('j1', 50);
        const call = calls[0]!;
        expect(new URL(call.url).pathname).toBe('/agent-jobs/set-priority');
        expect(call.init.method).toBe('POST');
        expect((call.init.headers as Record<string, string>).cookie).toBe('session=abc');
        expect(JSON.parse(String(call.init.body))).toEqual({ jobId: 'j1', priority: 50 });
    });

    test('throws AgentApiError with status, code and request id', async () => {
        const sdk = new AgentSdk({
            baseUrl: 'http://localhost:9005',
            token: 'tok',
            fetch: async () =>
                new Response(JSON.stringify({ defined: false, code: 'NOT_FOUND', status: 404, message: 'job not found' }), {
                    status: 404,
                    headers: { 'x-request-id': 'req-9' },
                }),
        });

        await expect(sdk.jobs.get('missing')).rejects.toMatchObject({
            name: 'AgentApiError',
            status: 404,
            code: 'NOT_FOUND',
            message: 'job not found',
            requestId: 'req-9',
        });
        await expect(sdk.jobs.get('missing')).rejects.toBeInstanceOf(AgentApiError);
    });
});
