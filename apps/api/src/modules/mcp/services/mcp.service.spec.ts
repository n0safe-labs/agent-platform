import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpService } from './mcp.service';
import type { AgentMcpServer, AgentMcpServerValues } from '../repositories/agent-mcp-servers.repository';

class MemoryServers {
    rows: AgentMcpServer[] = [];

    async list() {
        return [...this.rows].sort((a, b) => a.name.localeCompare(b.name));
    }

    async listEnabled() {
        return (await this.list()).filter((row) => row.enabled);
    }

    async findById(id: string) {
        return this.rows.find((row) => row.id === id) ?? null;
    }

    async findByName(name: string) {
        return this.rows.find((row) => row.name === name) ?? null;
    }

    async insert(values: AgentMcpServerValues) {
        const row: AgentMcpServer = { id: randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...values };
        this.rows.push(row);
        return row;
    }

    async update(id: string, values: AgentMcpServerValues) {
        const index = this.rows.findIndex((row) => row.id === id);
        const row: AgentMcpServer = { ...this.rows[index], ...values, updatedAt: new Date() };
        this.rows[index] = row;
        return row;
    }

    async remove(id: string) {
        const before = this.rows.length;
        this.rows = this.rows.filter((row) => row.id !== id);
        return this.rows.length < before;
    }
}

interface RecordedRequest {
    method: string;
    headers: IncomingMessage['headers'];
    body: Record<string, unknown>;
}

type Mode = 'json' | 'sse';

function respond(mode: Mode, res: ServerResponse, payload: unknown): void {
    if (mode === 'sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
        return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
}

async function startFakeMcp(mode: Mode, options: { failTools?: boolean } = {}) {
    const requests: RecordedRequest[] = [];
    const server: Server = createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => (raw += chunk));
        req.on('end', () => {
            const body = JSON.parse(raw) as Record<string, unknown>;
            requests.push({ method: String(body.method), headers: req.headers, body });
            const id = body.id;
            if (body.method === 'initialize') {
                res.setHeader('mcp-session-id', 'session-1');
                respond(mode, res, { jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '0' } } });
            } else if (body.method === 'notifications/initialized') {
                res.writeHead(202).end();
            } else if (body.method === 'tools/list') {
                if (options.failTools) respond(mode, res, { jsonrpc: '2.0', id, error: { code: -32601, message: 'tools are off' } });
                else respond(mode, res, { jsonrpc: '2.0', id, result: { tools: [{ name: 'alpha' }, { name: 'beta' }] } });
            } else {
                res.writeHead(400).end();
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    return { url: `http://127.0.0.1:${port}/mcp`, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe('McpService', () => {
    let servers: MemoryServers;
    let service: McpService;

    beforeEach(() => {
        servers = new MemoryServers();
        service = new McpService(servers as never);
    });

    it('creates a server, encrypts the token at rest and never returns it', async () => {
        const view = await service.save({ name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-supersecret', enabled: true });
        expect(view).toMatchObject({ name: 'linear', url: 'https://mcp.example.com/rpc', enabled: true, tokenSet: true });
        expect(JSON.stringify(view)).not.toContain('supersecret');
        expect(JSON.stringify(servers.rows)).not.toContain('supersecret');
        expect(servers.rows[0].tokenEnc?.split(':')).toHaveLength(4);
        expect((await service.list())[0]).toMatchObject({ id: view.id, tokenSet: true });
        expect(JSON.stringify(await service.list())).not.toContain('supersecret');
    });

    it('keeps the stored token when the token is omitted', async () => {
        const created = await service.save({ name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-first', enabled: true });
        await service.save({ id: created.id, name: 'linear', url: 'https://mcp.example.com/rpc', enabled: true });
        expect(await service.enabledForWorkers()).toEqual([{ name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-first' }]);
    });

    it('keeps the stored token when the token is empty', async () => {
        const created = await service.save({ name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-first', enabled: true });
        await service.save({ id: created.id, name: 'linear', url: 'https://mcp.example.com/rpc', token: '', enabled: true });
        expect(await service.enabledForWorkers()).toEqual([{ name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-first' }]);
    });

    it('replaces the stored token when a new one is provided', async () => {
        const created = await service.save({ name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-first', enabled: true });
        await service.save({ id: created.id, name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-second', enabled: true });
        expect(await service.enabledForWorkers()).toEqual([{ name: 'linear', url: 'https://mcp.example.com/rpc', token: 'sk-second' }]);
    });

    it('updates by name when no id is given, instead of creating a duplicate', async () => {
        const created = await service.save({ name: 'linear', url: 'https://old.example.com', enabled: true });
        const updated = await service.save({ name: 'linear', url: 'https://new.example.com', enabled: false });
        expect(updated.id).toBe(created.id);
        expect(servers.rows).toHaveLength(1);
        expect(updated.url).toBe('https://new.example.com');
        expect(updated.enabled).toBe(false);
    });

    it('creates without a token (tokenSet false)', async () => {
        const view = await service.save({ name: 'docs', url: 'http://localhost:8080/mcp', enabled: true });
        expect(view.tokenSet).toBe(false);
        expect(await service.enabledForWorkers()).toEqual([{ name: 'docs', url: 'http://localhost:8080/mcp', token: null }]);
    });

    it('rejects invalid names, urls and oversized tokens', async () => {
        await expect(service.save({ name: 'a', url: 'https://example.com', enabled: true })).rejects.toThrow(/2-40 characters/);
        await expect(service.save({ name: 'bad name', url: 'https://example.com', enabled: true })).rejects.toThrow(/2-40 characters/);
        await expect(service.save({ name: 'ok', url: 'not a url', enabled: true })).rejects.toThrow(/http\(s\) URL/);
        await expect(service.save({ name: 'ok', url: 'ftp://example.com', enabled: true })).rejects.toThrow(/http\(s\) URL/);
        await expect(service.save({ name: 'ok', url: 'https://example.com', token: 'x'.repeat(4001), enabled: true })).rejects.toThrow(/4000/);
    });

    it('refuses to rename a server onto another server name, and to update an unknown id', async () => {
        await service.save({ name: 'one', url: 'https://example.com', enabled: true });
        const two = await service.save({ name: 'two', url: 'https://example.com', enabled: true });
        await expect(service.save({ id: two.id, name: 'one', url: 'https://example.com', enabled: true })).rejects.toThrow(/already exists/);
        await expect(service.save({ id: randomUUID(), name: 'three', url: 'https://example.com', enabled: true })).rejects.toThrow(/not found/);
    });

    it('removes a server', async () => {
        const created = await service.save({ name: 'linear', url: 'https://example.com', enabled: true });
        expect(await service.remove(created.id)).toBe(true);
        expect(await service.remove(created.id)).toBe(false);
        expect(await service.list()).toEqual([]);
    });

    it('enabledForWorkers only exposes enabled servers, with decrypted tokens', async () => {
        await service.save({ name: 'on', url: 'https://on.example.com', token: 'sk-on', enabled: true });
        await service.save({ name: 'off', url: 'https://off.example.com', token: 'sk-off', enabled: false });
        expect(await service.enabledForWorkers()).toEqual([{ name: 'on', url: 'https://on.example.com', token: 'sk-on' }]);
    });

    describe('test()', () => {
        let fake: Awaited<ReturnType<typeof startFakeMcp>> | null = null;

        afterEach(async () => {
            await fake?.close();
            fake = null;
        });

        for (const mode of ['json', 'sse'] as const) {
            it(`lists tools over plain ${mode === 'json' ? 'JSON' : 'SSE'}, with the bearer token and session id`, async () => {
                fake = await startFakeMcp(mode);
                const created = await service.save({ name: 'fake', url: fake.url, token: 'sk-token', enabled: true });
                expect(await service.test(created.id)).toEqual({ ok: true, tools: ['alpha', 'beta'], error: null });

                const [initialize, initialized, tools] = fake.requests;
                expect(initialize.method).toBe('initialize');
                expect(initialize.headers.authorization).toBe('Bearer sk-token');
                expect(initialize.headers.accept).toBe('application/json, text/event-stream');
                expect(initialized.method).toBe('notifications/initialized');
                expect(initialized.body.id).toBeUndefined();
                expect(tools.headers['mcp-session-id']).toBe('session-1');
            });
        }

        it('reports a JSON-RPC error instead of throwing', async () => {
            fake = await startFakeMcp('json', { failTools: true });
            const created = await service.save({ name: 'fake', url: fake.url, enabled: true });
            expect(await service.test(created.id)).toEqual({ ok: false, tools: [], error: 'tools are off' });
        });

        it('reports an unreachable server and an unknown id instead of throwing', async () => {
            const created = await service.save({ name: 'down', url: 'http://127.0.0.1:1/mcp', enabled: true });
            expect(await service.test(created.id)).toMatchObject({ ok: false, tools: [] });
            expect(await service.test(randomUUID())).toEqual({ ok: false, tools: [], error: 'MCP server not found' });
        });
    });
});
