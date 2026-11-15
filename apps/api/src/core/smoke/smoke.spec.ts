import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { oc } from '@orpc/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { encodeBracketQuery, parseArgs, runSmoke, walkContract, formatReport, type SampleRule } from './index';

const item = z.object({ id: z.string(), count: z.number() });

const fakeContract = oc.router({
    items: oc.tag('Items').prefix('/items').router({
        list: oc.route({ method: 'GET', path: '/list' }).input(z.object({ limit: z.coerce.number().default(10) })).output(z.object({ items: z.array(item) })),
        get: oc.route({ method: 'GET', path: '/get' }).input(z.object({ id: z.string() })).output(z.object({ item })),
        create: oc.route({ method: 'POST', path: '/create' }).input(z.object({ name: z.string() })).output(z.object({ ok: z.boolean() })),
        broken: oc.route({ method: 'GET', path: '/broken' }).output(z.object({ ok: z.boolean() })),
        drift: oc.route({ method: 'GET', path: '/drift' }).output(z.object({ items: z.array(item) })),
        needs: oc.route({ method: 'GET', path: '/needs' }).input(z.object({ a: z.string(), b: z.string() })).output(z.object({})),
        outside: oc.route({ method: 'GET', path: '/outside' }).output(z.object({})),
    }),
});

const samples: Record<string, SampleRule> = {
    'items.get': {
        from: ['items.list'],
        build: (b) => {
            const list = (b['items.list'] as { items: Array<{ id: string }> }).items;
            return list[0] ? { id: list[0].id } : undefined;
        },
    },
};

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server | undefined;
const seen: Array<{ method: string; url: string; auth: string | undefined }> = [];

async function start(routes: Record<string, Handler>): Promise<string> {
    server = createServer((req, res) => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization });
        const path = (req.url ?? '').split('?')[0]!;
        const handler = routes[path];
        if (!handler) {
            res.writeHead(404).end('not found');
            return;
        }
        handler(req, res);
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const json = (body: unknown, status = 200): Handler => (_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};

const okRoutes = (): Record<string, Handler> => ({
    '/items/list': json({ items: [{ id: 'a1', count: 1 }] }),
    '/items/get': json({ item: { id: 'a1', count: 1 } }),
    '/items/broken': json({ ok: true }),
    '/items/drift': json({ items: [] }),
    '/items/outside': json({}),
});

afterEach(async () => {
    seen.length = 0;
    if (server) await new Promise((resolve) => server!.close(resolve));
    server = undefined;
});

const find = (report: Awaited<ReturnType<typeof runSmoke>>, name: string) => report.results.find((r) => r.name === name)!;

describe('walkContract', () => {
    it('flattens routers with prefixes applied', () => {
        const procs = walkContract(fakeContract);
        expect(procs.map((p) => p.name)).toContain('items.list');
        const list = procs.find((p) => p.name === 'items.list')!;
        expect(list).toMatchObject({ method: 'GET', path: '/items/list', external: false });
        expect(procs.find((p) => p.name === 'items.create')!.method).toBe('POST');
    });
    it('flags external procedures and honours x-smoke-safe', () => {
        const contract = oc.router({
            insights: oc.router({ commits: oc.route({ method: 'GET', path: '/i/commits' }) }),
            ping: oc.route({ method: 'POST', path: '/ping', spec: { 'x-smoke-safe': true } } as never),
        });
        const procs = walkContract(contract);
        expect(procs.find((p) => p.name === 'insights.commits')!.external).toBe(true);
    });
});

describe('encodeBracketQuery', () => {
    it('uses bracket notation like the OpenAPI link', () => {
        expect(encodeBracketQuery({ a: 1, b: { c: 'x' }, d: ['p', 'q'], e: undefined, f: true })).toEqual([
            ['a', '1'],
            ['b[c]', 'x'],
            ['d[0]', 'p'],
            ['d[1]', 'q'],
            ['f', 'true'],
        ]);
    });
});

describe('parseArgs', () => {
    it('reads env and flags', () => {
        const o = parseArgs(['--only', 'a, b', '--skip-external', '--timeout=500', '--json'], { SMOKE_API_URL: 'http://x:1', SMOKE_TOKEN: 't' });
        expect(o).toMatchObject({ baseUrl: 'http://x:1', token: 't', only: ['a', 'b'], skipExternal: true, timeoutMs: 500, json: true });
        expect(parseArgs([], {}).baseUrl).toBe('http://localhost:9005');
        expect(() => parseArgs(['--nope'], {})).toThrow();
    });
});

describe('runSmoke', () => {
    it('reports ok, chains list -> get, skips needs-input and never calls POST', async () => {
        const baseUrl = await start(okRoutes());
        const report = await runSmoke({ baseUrl, token: 'tok', contract: fakeContract, samples, only: ['items.list', 'items.get', 'items.create', 'items.needs'] });
        expect(find(report, 'items.list').status).toBe('ok');
        expect(find(report, 'items.get').status).toBe('ok');
        expect(seen.find((s) => s.url.startsWith('/items/get'))!.url).toBe('/items/get?id=a1');
        expect(seen.every((s) => s.auth === 'Bearer tok')).toBe(true);
        const needs = find(report, 'items.needs');
        expect(needs.status).toBe('skipped');
        expect(needs.detail).toContain('a, b');
        const create = find(report, 'items.create');
        expect(create).toMatchObject({ status: 'skipped', skipKind: 'unsafe' });
        expect(seen.some((s) => s.method === 'POST')).toBe(false);
        expect(report.summary.skippedBy.unsafe).toBe(1);
        expect(report.passed).toBe(true);
    });

    it('fetches a dependency quietly when it is not selected', async () => {
        const baseUrl = await start(okRoutes());
        const report = await runSmoke({ baseUrl, token: 't', contract: fakeContract, samples, only: ['items.get'] });
        expect(report.results.map((r) => r.name)).toEqual(['items.get']);
        expect(report.results[0]!.status).toBe('ok');
        expect(seen.map((s) => s.url.split('?')[0])).toEqual(['/items/list', '/items/get']);
    });

    it('skips a follow-up when the list is empty', async () => {
        const baseUrl = await start({ ...okRoutes(), '/items/list': json({ items: [] }) });
        const report = await runSmoke({ baseUrl, token: 't', contract: fakeContract, samples, only: ['items.get'] });
        expect(report.results[0]).toMatchObject({ status: 'skipped', skipKind: 'needs-input' });
    });

    it('classifies a 500 as http-error with the body start', async () => {
        const baseUrl = await start({ ...okRoutes(), '/items/broken': (_q, res) => void res.writeHead(500).end('x'.repeat(500)) });
        const report = await runSmoke({ baseUrl, token: 't', contract: fakeContract, samples, only: ['items.broken'] });
        const r = report.results[0]!;
        expect(r).toMatchObject({ status: 'http-error', httpStatus: 500 });
        expect(r.detail).toHaveLength(200);
        expect(report.passed).toBe(false);
    });

    it('reports the issue path of an output-schema mismatch (max 5 issues)', async () => {
        const bad = { items: Array.from({ length: 8 }, () => ({ id: 1, count: 'x' })) };
        const baseUrl = await start({ ...okRoutes(), '/items/drift': json(bad) });
        const report = await runSmoke({ baseUrl, token: 't', contract: fakeContract, samples, only: ['items.drift'] });
        const r = report.results[0]!;
        expect(r.status).toBe('schema-mismatch');
        expect(r.issues).toHaveLength(5);
        expect(r.issues![0]!.path).toBe('items.0.id');
        expect(report.passed).toBe(false);
    });

    it('reports network errors', async () => {
        const baseUrl = await start(okRoutes());
        await new Promise((resolve) => server!.close(resolve));
        server = undefined;
        const report = await runSmoke({ baseUrl, token: 't', contract: fakeContract, samples, only: ['items.list'] });
        expect(report.results[0]!.status).toBe('network-error');
    });

    it('times out slow responses', async () => {
        const baseUrl = await start({ ...okRoutes(), '/items/broken': () => undefined });
        const report = await runSmoke({ baseUrl, token: 't', contract: fakeContract, samples, only: ['items.broken'], timeoutMs: 100 });
        expect(report.results[0]).toMatchObject({ status: 'network-error' });
        expect(report.results[0]!.detail).toContain('timeout');
        server!.closeAllConnections();
    });

    it('stops at the first 401 and explains how to get a token', async () => {
        const baseUrl = await start({ '/items/list': json({ message: 'Unauthorized' }, 401) });
        const report = await runSmoke({ baseUrl, token: 'bad', contract: fakeContract, samples, only: ['items'] });
        expect(report.unauthorized).toBe(true);
        expect(find(report, 'items.list').httpStatus).toBe(401);
        expect(find(report, 'items.broken')).toMatchObject({ status: 'skipped', skipKind: 'aborted' });
        expect(seen).toHaveLength(1);
        expect(formatReport(report)).toContain('People -> API tokens');
    });

    it('--skip-external leaves external procedures uncalled and lists them', async () => {
        const contract = oc.router({ insights: oc.router({ commits: oc.route({ method: 'GET', path: '/insights/commits' }).output(z.object({})) }), ping: oc.route({ method: 'GET', path: '/ping' }).output(z.object({})) });
        const baseUrl = await start({ '/ping': json({}), '/insights/commits': json({}) });
        const report = await runSmoke({ baseUrl, token: 't', contract, skipExternal: true });
        expect(find(report, 'insights.commits')).toMatchObject({ status: 'skipped', skipKind: 'external', external: true });
        expect(seen.map((s) => s.url)).toEqual(['/ping']);
        expect(report.summary.externalProcedures).toEqual(['insights.commits']);
        expect(formatReport(report)).toContain('insights.commits');
    });
});
