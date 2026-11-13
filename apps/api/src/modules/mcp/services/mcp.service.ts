import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { decryptSecret, encryptSecret } from '@/core/crypto/encryption';
import { AgentMcpServersRepository, type AgentMcpServer } from '../repositories/agent-mcp-servers.repository';

const PROTOCOL_VERSION = '2025-06-18';
const REQUEST_TIMEOUT_MS = 10_000;
const NAME_PATTERN = /^[a-zA-Z0-9_-]{2,40}$/;

export interface McpServerView {
    id: string;
    name: string;
    url: string;
    enabled: boolean;
    tokenSet: boolean;
    updatedAt: string;
}

export interface McpServerInput {
    id?: string;
    name: string;
    url: string;
    token?: string;
    enabled: boolean;
}

export interface McpTestResult {
    ok: boolean;
    tools: string[];
    error: string | null;
}

interface JsonRpcMessage {
    result?: unknown;
    error?: { code?: number; message?: string };
}

function parsePayload(text: string): JsonRpcMessage | null {
    const body = text.trim();
    if (!body) return null;
    if (body.startsWith('{')) {
        try {
            return JSON.parse(body) as JsonRpcMessage;
        } catch {
            return null;
        }
    }
    // SSE: JSON-RPC messages arrive as `data:` lines, one per event.
    const events: string[] = [];
    let data: string[] = [];
    for (const line of body.split(/\r?\n/)) {
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        else if (line === '' && data.length) {
            events.push(data.join('\n'));
            data = [];
        }
    }
    if (data.length) events.push(data.join('\n'));
    for (const event of events.reverse()) {
        try {
            const parsed = JSON.parse(event);
            if (parsed && typeof parsed === 'object') return parsed as JsonRpcMessage;
        } catch {
            // Not JSON (keep looking): servers may interleave comments or ping events.
        }
    }
    return null;
}

function resultOf(message: JsonRpcMessage | null): unknown {
    if (!message) throw new Error('The MCP server returned an empty response');
    if (message.error) throw new Error(message.error.message || 'The MCP server returned an error');
    if (!('result' in message)) throw new Error('The MCP server returned an unexpected response');
    return message.result;
}

interface RpcResult {
    message: JsonRpcMessage | null;
    sessionId: string | null;
}

/** One HTTP JSON-RPC call, accepting plain JSON or SSE responses. */
async function rpc(url: string, body: Record<string, unknown>, token: string | null, sessionId: string | null): Promise<RpcResult> {
    const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
    };
    if (token) headers.authorization = `Bearer ${token}`;
    if (sessionId) {
        headers['mcp-session-id'] = sessionId;
        headers['mcp-protocol-version'] = PROTOCOL_VERSION;
    }
    const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const nextSession = response.headers.get('mcp-session-id') ?? sessionId;
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
    return { message: parsePayload(text), sessionId: nextSession };
}

/** initialize -> notifications/initialized -> tools/list. Throws on any transport or protocol error. */
async function listTools(url: string, token: string | null): Promise<string[]> {
    const initialized = await rpc(
        url,
        {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'agent-platform', version: '1.0.0' } },
        },
        token,
        null,
    );
    resultOf(initialized.message);
    await rpc(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, token, initialized.sessionId);
    const listed = await rpc(url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, token, initialized.sessionId);
    const result = resultOf(listed.message) as { tools?: Array<{ name?: unknown }> };
    return (result.tools ?? []).map((tool) => tool?.name).filter((name): name is string => typeof name === 'string');
}

/** Administrators' registry of MCP servers agent jobs can use. Tokens are encrypted at rest and never returned. */
@Injectable()
export class McpService {
    constructor(private readonly servers: AgentMcpServersRepository) {}

    private view(row: AgentMcpServer): McpServerView {
        return {
            id: row.id,
            name: row.name,
            url: row.url,
            enabled: row.enabled,
            tokenSet: Boolean(row.tokenEnc),
            updatedAt: row.updatedAt.toISOString(),
        };
    }

    private tokenOf(row: AgentMcpServer): string | null {
        if (!row.tokenEnc) return null;
        try {
            return decryptSecret(row.tokenEnc);
        } catch {
            return null; // unreadable (key rotated): behave as "no token" instead of crashing
        }
    }

    async list(): Promise<McpServerView[]> {
        return (await this.servers.list()).map((row) => this.view(row));
    }

    /** Create (by name) or update (by id, or by name when no id is given). Omitted/empty tokens keep the stored one. */
    async save(input: McpServerInput): Promise<McpServerView> {
        const name = input.name.trim();
        if (!NAME_PATTERN.test(name)) throw new BadRequestException('Name must be 2-40 characters: letters, numbers, "-" or "_"');
        const url = input.url.trim();
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            throw new BadRequestException('URL must be a valid http(s) URL');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new BadRequestException('URL must be a valid http(s) URL');
        const token = input.token?.trim();
        if (token && token.length > 4000) throw new BadRequestException('Token must be at most 4000 characters');

        const byName = await this.servers.findByName(name);
        const existing = input.id ? await this.servers.findById(input.id) : byName;
        if (input.id && !existing) throw new NotFoundException('MCP server not found');
        if (existing && byName && byName.id !== existing.id) throw new ConflictException(`An MCP server named “${name}” already exists`);

        const values = {
            name,
            url,
            tokenEnc: token ? encryptSecret(token) : (existing?.tokenEnc ?? null),
            enabled: input.enabled,
        };
        const row = existing ? await this.servers.update(existing.id, values) : await this.servers.insert(values);
        return this.view(row);
    }

    async remove(id: string): Promise<boolean> {
        return await this.servers.remove(id);
    }

    /** Never throws: an unreachable or misbehaving server is reported as `ok: false`. */
    async test(id: string): Promise<McpTestResult> {
        const row = await this.servers.findById(id);
        if (!row) return { ok: false, tools: [], error: 'MCP server not found' };
        try {
            return { ok: true, tools: await listTools(row.url, this.tokenOf(row)), error: null };
        } catch (error) {
            return { ok: false, tools: [], error: error instanceof Error ? error.message : String(error) };
        }
    }

    /** Enabled servers with decrypted tokens, for the worker environment. The only place a token leaves this module. */
    async enabledForWorkers(): Promise<Array<{ name: string; url: string; token: string | null }>> {
        const rows = await this.servers.listEnabled();
        return rows.map((row) => ({ name: row.name, url: row.url, token: this.tokenOf(row) }));
    }

    /** Servers that exist but are switched off: an agent may ask to use one, and a person decides. */
    async requestableNames(): Promise<string[]> {
        return (await this.servers.list()).filter((row) => !row.enabled).map((row) => row.name);
    }

    /** Named servers with decrypted tokens, whether or not they are on by default (only after a person approved the request). */
    async namedForWorkers(names: readonly string[]): Promise<Array<{ name: string; url: string; token: string | null }>> {
        if (!names.length) return [];
        return (await this.servers.list()).filter((row) => names.includes(row.name)).map((row) => ({ name: row.name, url: row.url, token: this.tokenOf(row) }));
    }
}
