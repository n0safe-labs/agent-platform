/** MCP over HTTP ("streamable HTTP" subset): JSON-RPC 2.0, one JSON response per request. Pure: services are passed in. */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_CALLS_PER_MINUTE = 30;

export interface McpTool {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

export interface McpDeps {
    listTools(): Promise<McpTool[]>;
    callTool(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean; /** Machine-readable reason (`needs_approval`), also sent as structuredContent. */ code?: string }>;
    /** Count one tool call against the job's budget; false when it is over. */
    allowCall(): boolean;
}

export interface McpHttpResult {
    status: number;
    body?: unknown;
}

const error = (id: unknown, code: number, message: string, status = 200): McpHttpResult => ({ status, body: { jsonrpc: '2.0', id: id ?? null, error: { code, message } } });
const ok = (id: unknown, result: unknown): McpHttpResult => ({ status: 200, body: { jsonrpc: '2.0', id, result } });
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export async function dispatchMcp(message: unknown, deps: McpDeps): Promise<McpHttpResult> {
    if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return error(isRecord(message) ? message.id : null, -32600, 'Invalid request', 400);
    const { method } = message;
    const hasId = message.id !== undefined && message.id !== null;
    if (!hasId) return { status: 202 }; // notifications (`notifications/initialized`, cancellations...) need no answer
    const id = message.id;
    const params = isRecord(message.params) ? message.params : {};

    switch (method) {
        case 'initialize': {
            const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
            const version = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : SUPPORTED_PROTOCOL_VERSIONS[1];
            return ok(id, { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'platform', version: '1.0.0' } });
        }
        case 'ping':
            return ok(id, {});
        case 'tools/list': {
            const tools = await deps.listTools();
            return ok(id, { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) });
        }
        case 'tools/call': {
            if (typeof params.name !== 'string' || !params.name) return error(id, -32602, 'Missing tool name');
            if (params.arguments !== undefined && !isRecord(params.arguments)) return error(id, -32602, 'arguments must be an object');
            if (!deps.allowCall()) return error(id, -32029, `Rate limit: at most ${MAX_CALLS_PER_MINUTE} calls per minute`, 429);
            const result = await deps.callTool(params.name, (params.arguments as Record<string, unknown> | undefined) ?? {});
            return ok(id, { content: [{ type: 'text', text: result.content }], isError: result.isError, ...(result.code ? { structuredContent: { code: result.code } } : {}) });
        }
        default:
            return error(id, -32601, `Method not found: ${method}`);
    }
}

/** At most `max` events per `windowMs` per key (a job). */
export class CallRateLimiter {
    private readonly hits = new Map<string, number[]>();

    constructor(
        private readonly max: number = MAX_CALLS_PER_MINUTE,
        private readonly windowMs: number = 60_000,
    ) {}

    allow(key: string, now: number = Date.now()): boolean {
        const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
        if (recent.length >= this.max) {
            this.hits.set(key, recent);
            return false;
        }
        recent.push(now);
        this.hits.set(key, recent);
        if (this.hits.size > 5000) for (const [other, times] of this.hits) if (times.every((at) => now - at >= this.windowMs)) this.hits.delete(other);
        return true;
    }
}
