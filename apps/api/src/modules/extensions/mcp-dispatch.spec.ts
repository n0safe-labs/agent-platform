import { describe, expect, it, vi } from 'vitest';
import { CallRateLimiter, dispatchMcp, type McpDeps } from './mcp-dispatch';

const deps = (over: Partial<McpDeps> = {}): McpDeps => ({
    listTools: async () => [{ name: 'knowledge_search', description: 'd', inputSchema: { type: 'object' } }],
    callTool: async (name, args) => ({ content: `${name}:${JSON.stringify(args)}`, isError: false }),
    allowCall: () => true,
    ...over,
});
const req = (method: string, params?: unknown, id: unknown = 1) => ({ jsonrpc: '2.0', id, method, params });

describe('dispatchMcp', () => {
    it('initializes with tools capability and server info', async () => {
        const out = await dispatchMcp(req('initialize', { protocolVersion: '2025-03-26' }), deps());
        expect(out.status).toBe(200);
        expect(out.body).toMatchObject({ id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'platform' } } });
    });
    it('answers 202 without a body to notifications', async () => {
        const out = await dispatchMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, deps());
        expect(out).toEqual({ status: 202 });
    });
    it('pings and lists tools', async () => {
        expect((await dispatchMcp(req('ping'), deps())).body).toMatchObject({ result: {} });
        expect((await dispatchMcp(req('tools/list'), deps())).body).toMatchObject({ result: { tools: [{ name: 'knowledge_search' }] } });
    });
    it('calls a tool and wraps the text', async () => {
        const out = await dispatchMcp(req('tools/call', { name: 'knowledge_search', arguments: { query: 'x' } }), deps());
        expect(out.body).toMatchObject({ result: { content: [{ type: 'text', text: 'knowledge_search:{"query":"x"}' }], isError: false } });
    });
    it('passes a machine-readable code (needs_approval) through as structuredContent', async () => {
        const callTool = async () => ({ content: 'needs_approval: stop', isError: true, code: 'needs_approval' });
        const out = await dispatchMcp(req('tools/call', { name: 'ticket_create', arguments: {} }), deps({ callTool }));
        expect(out.body).toMatchObject({ result: { isError: true, structuredContent: { code: 'needs_approval' } } });
        const plain = await dispatchMcp(req('tools/call', { name: 'a' }), deps());
        expect(JSON.stringify(plain.body)).not.toContain('structuredContent');
    });
    it('rejects unknown methods and malformed requests', async () => {
        expect((await dispatchMcp(req('nope'), deps())).body).toMatchObject({ error: { code: -32601 } });
        expect((await dispatchMcp({ hello: 1 }, deps())).status).toBe(400);
        expect((await dispatchMcp([req('ping')], deps())).status).toBe(400);
        expect((await dispatchMcp(req('tools/call', {}), deps())).body).toMatchObject({ error: { code: -32602 } });
    });
    it('answers 429 when over the rate limit, without calling the tool', async () => {
        const callTool = vi.fn();
        const out = await dispatchMcp(req('tools/call', { name: 'a' }), deps({ allowCall: () => false, callTool }));
        expect(out.status).toBe(429);
        expect(out.body).toMatchObject({ error: { code: -32029 } });
        expect(callTool).not.toHaveBeenCalled();
    });
});

describe('CallRateLimiter', () => {
    it('allows 30 per minute per key and recovers', () => {
        const limiter = new CallRateLimiter(30, 60_000);
        for (let i = 0; i < 30; i++) expect(limiter.allow('job', 1000)).toBe(true);
        expect(limiter.allow('job', 2000)).toBe(false);
        expect(limiter.allow('other', 2000)).toBe(true);
        expect(limiter.allow('job', 62_000)).toBe(true);
    });
});
