// MCP (Model Context Protocol) over HTTP: pluggable context for the native agent. Servers come from the
// AGENT_MCP_SERVERS env var as a JSON array of { name, url, token? }. Nothing here may fail a run: a server that
// does not answer is skipped and its tools are simply not offered to the model.
import { createHash } from 'node:crypto';
import { jsonObjects } from './agent-loop.mjs';

const NAME_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;
const MAX_TOOL_NAME = 64;
const MAX_OUTPUT = 4000;
const warn = (message) => console.warn(`native agent: AGENT_MCP_SERVERS: ${message}`);

/** Reads AGENT_MCP_SERVERS. Invalid entries are dropped with a warning; this never throws. */
export function parseMcpServers(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return [];
    let list;
    try {
        list = JSON.parse(raw);
    } catch {
        warn('not valid JSON, ignoring the whole value');
        return [];
    }
    if (!Array.isArray(list)) {
        warn('expected a JSON array of { name, url, token? }, ignoring the whole value');
        return [];
    }
    const out = [];
    const seen = new Set();
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') { warn('entry is not an object, ignored'); continue; }
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (!NAME_PATTERN.test(name)) { warn(`invalid name ${JSON.stringify(entry.name)}, entry ignored`); continue; }
        if (seen.has(name)) { warn(`duplicate name "${name}", entry ignored`); continue; }
        let url;
        try { url = new URL(String(entry.url)); } catch { warn(`invalid url for "${name}", entry ignored`); continue; }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') { warn(`url for "${name}" must be http(s), entry ignored`); continue; }
        if (entry.token !== undefined && typeof entry.token !== 'string') { warn(`token for "${name}" must be a string, entry ignored`); continue; }
        // Project settings may add the headers a server needs (tenant id, extra auth). Names are HTTP tokens; values are single-line.
        const headers = {};
        if (entry.headers !== undefined) {
            if (!entry.headers || typeof entry.headers !== 'object' || Array.isArray(entry.headers)) {
                warn(`headers for "${name}" must be an object, ignored`);
            } else {
                const reserved = new Set(['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version']);
                for (const [key, value] of Object.entries(entry.headers)) {
                    if (reserved.has(key.toLowerCase()) || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key) || typeof value !== 'string' || /[\r\n]/.test(value)) { warn(`invalid header "${key}" for "${name}", ignored`); continue; }
                    headers[key] = value.slice(0, 2000);
                }
            }
        }
        seen.add(name);
        out.push({ name, url: url.href, ...(entry.token ? { token: entry.token } : {}), ...(Object.keys(headers).length ? { headers } : {}) });
    }
    return out;
}

const sanitize = (text) => String(text ?? '').replace(/[^a-zA-Z0-9_-]/g, '_');
const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8);

/** OpenAI function name for an MCP tool: `mcp__<server>__<tool>`, <= 64 chars, unique among `used`. */
export function mcpToolName(server, tool, used = new Set()) {
    const base = `mcp__${sanitize(server)}__${sanitize(tool)}`;
    let name = base.length <= MAX_TOOL_NAME ? base : `${base.slice(0, MAX_TOOL_NAME - 9)}-${digest(base)}`;
    for (let attempt = 2; used.has(name); attempt++) {
        const suffix = `-${digest(`${base}#${attempt}`)}`;
        name = `${base.slice(0, MAX_TOOL_NAME - suffix.length)}${suffix}`;
    }
    used.add(name);
    return name;
}

/** One JSON-RPC document from a plain JSON or SSE body, preferring the one matching the request id. */
function pickDocument(text, id) {
    try { return JSON.parse(text); } catch { /* fall through to the tolerant reader */ }
    const objects = jsonObjects(text);
    return objects.find((entry) => entry && entry.id === id) ?? objects.pop() ?? null;
}

function renderContent(result) {
    const parts = [];
    for (const entry of Array.isArray(result?.content) ? result.content : []) {
        if (entry?.type === 'text' && typeof entry.text === 'string') parts.push(entry.text);
        else parts.push(JSON.stringify(entry));
    }
    return parts.join('\n').slice(0, MAX_OUTPUT);
}

async function connectServer(server, { fetchImpl, timeoutMs }) {
    let session = null;
    let nextId = 0;
    const send = async (payload, { notify = false } = {}) => {
        const response = await fetchImpl(server.url, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                ...(server.token ? { authorization: `Bearer ${server.token}` } : {}),
                ...(server.headers ?? {}),
                ...(session ? { 'mcp-session-id': session } : {}),
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(timeoutMs),
        });
        const assigned = response.headers?.get?.('mcp-session-id');
        if (assigned) session = assigned;
        const text = await response.text();
        if (!response.ok) throw new Error(`HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
        if (notify || !text.trim()) return null;
        const document = pickDocument(text, payload.id);
        if (!document) throw new Error('the answer is not JSON');
        if (document.error) throw new Error(document.error.message ?? JSON.stringify(document.error));
        return document.result;
    };
    await send({
        jsonrpc: '2.0',
        id: ++nextId,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent-platform', version: '1.0.0' } },
    });
    await send({ jsonrpc: '2.0', method: 'notifications/initialized' }, { notify: true });
    const listed = await send({ jsonrpc: '2.0', id: ++nextId, method: 'tools/list', params: {} });
    return {
        tools: Array.isArray(listed?.tools) ? listed.tools : [],
        async call(name, args) {
            return send({ jsonrpc: '2.0', id: ++nextId, method: 'tools/call', params: { name, arguments: args } });
        },
    };
}

/** Connects every server in turn, skipping the ones that fail. Returns OpenAI definitions plus a dispatcher. */
export async function connectMcpServers(servers, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
    const definitions = [];
    const routes = new Map();
    const used = new Set();
    for (const server of Array.isArray(servers) ? servers : []) {
        let connection;
        try {
            connection = await connectServer(server, { fetchImpl, timeoutMs });
        } catch (error) {
            console.warn(`native agent: MCP server "${server.name}" skipped: ${error?.message ?? error}`);
            continue;
        }
        for (const tool of connection.tools) {
            const original = String(tool?.name ?? '');
            if (!original) continue;
            const name = mcpToolName(server.name, original, used);
            definitions.push({
                type: 'function',
                function: {
                    name,
                    description: String(tool.description || `MCP tool ${original} from ${server.name}`),
                    parameters: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} },
                },
            });
            routes.set(name, { original, call: connection.call });
        }
    }
    return {
        definitions,
        names: [...routes.keys()],
        /** Never throws: a tool failure is information for the model, not a crash. */
        async call(fullName, rawArguments) {
            const route = routes.get(fullName);
            if (!route) return { ok: false, output: `Unknown tool "${fullName}"` };
            let args;
            try {
                args = typeof rawArguments === 'string' && rawArguments.trim() ? JSON.parse(rawArguments) : (rawArguments ?? {});
            } catch {
                return { ok: false, output: 'Arguments are not valid JSON' };
            }
            try {
                const result = await route.call(route.original, args);
                return { ok: result?.isError !== true, output: renderContent(result) };
            } catch (error) {
                return { ok: false, output: `MCP tool "${fullName}" failed: ${error?.message ?? error}` };
            }
        },
    };
}

/** Combines local tools with MCP tools; `mcp__` names go to MCP, everything else to the base tools. */
export function mergeTools(base, mcp) {
    if (!mcp?.definitions?.length) return base;
    return {
        definitions: [...base.definitions, ...mcp.definitions],
        names: [...(base.names ?? []), ...(mcp.names ?? [])],
        call: (name, args) => (String(name ?? '').startsWith('mcp__') ? mcp.call(name, args) : base.call(name, args)),
    };
}
