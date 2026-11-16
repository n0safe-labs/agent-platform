// http_request: lets the agent call the environments it may test (see env-policy.mjs) and its own sandbox on localhost.
// Redirects are followed by hand so that every hop is checked again. Link-local/metadata targets and non-http schemes
// are refused before any connection; tool output and errors are redacted before the model sees them.
// DNS for an operator-registered origin is trusted: only literal metadata/link-local addresses are refused here. The web
// tools (web_fetch, browser) go through web-policy's pinned fetch, which re-checks resolved addresses at connect time.
import { ToolError, truncate } from './tools.mjs';
import { checkRequest } from './env-policy.mjs';
import { isLinkLocalAddress, isMetadataAddress } from './web-policy.mjs';
import { redactSecrets } from './guards.mjs';

export const MAX_BODY_BYTES = 100_000;
export const MAX_RESPONSE_CHARS = 20_000;
export const MAX_HOPS = 3;
export const TIMEOUT_MS = 20_000;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'te', 'keep-alive', 'proxy-authorization', 'proxy-connection']);
const SHOWN_HEADERS = ['content-type', 'content-length', 'location', 'set-cookie', 'cache-control', 'www-authenticate', 'retry-after', 'etag', 'server', 'x-request-id'];

export const HTTP_REQUEST = {
    type: 'function',
    function: {
        name: 'http_request',
        description:
            'Send an HTTP request to a running environment you were given for testing (or to your own sandbox on localhost) and see the status, key headers and the start of the body. ' +
            'Production environments only accept GET and HEAD; other environments accept writes only when the platform says so. Other hosts are refused. Redirects are followed (max 3) only to allowed hosts. Authorization and Cookie headers are allowed.',
        parameters: {
            type: 'object',
            properties: {
                method: { type: 'string', description: 'GET, HEAD, POST, PUT, PATCH or DELETE. Default GET.' },
                url: { type: 'string', description: 'Absolute http(s) URL, no user:pass@.' },
                headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Request headers (string values).' },
                body: { type: 'string', description: 'Request body, max 100 KB.' },
                expect_status: { type: 'integer', description: 'If given, the result says whether the status matched.' },
            },
            required: ['url'],
            additionalProperties: false,
        },
    },
};

/** `{definitions, names, call}` like createTools: handlers throw ToolError, call never throws. `sanitize` sees every
 * string before the model does, so a secret in a body or an error message is redacted at the boundary. */
export function makeToolset(definitions, handlers, { sanitize = (text) => text } = {}) {
    const clean = (value) => {
        const text = String(value ?? '');
        try {
            return sanitize(text);
        } catch {
            return text;
        }
    };
    return {
        definitions,
        names: Object.keys(handlers),
        async call(name, rawArguments) {
            const handler = handlers[name];
            if (!handler) return { ok: false, output: clean(`Unknown tool "${name}"`) };
            let args;
            try {
                args = typeof rawArguments === 'string' && rawArguments.trim() ? JSON.parse(rawArguments) : (rawArguments ?? {});
            } catch {
                return { ok: false, output: clean('Arguments are not valid JSON') };
            }
            try {
                return { ok: true, output: clean(await handler(args && typeof args === 'object' ? args : {})) };
            } catch (error) {
                return { ok: false, output: clean(error instanceof ToolError ? error.message : `Tool failed: ${error?.code ?? error?.message ?? 'error'}`) };
            }
        },
    };
}

/** Why a literal target may never be connected to, even on an operator-listed host; null when it is fine. */
function targetRefusal(url) {
    let host;
    try {
        host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
        return 'invalid URL.';
    }
    if (isMetadataAddress(host)) return `${host} is the cloud metadata service; it is never reachable.`;
    if (isLinkLocalAddress(host)) return `${host} is a link-local address; it is never reachable.`;
    return null;
}

function cleanHeaders(headers) {
    const out = {};
    if (headers === undefined || headers === null) return out;
    if (typeof headers !== 'object' || Array.isArray(headers)) throw new ToolError('headers must be an object of strings');
    for (const [key, value] of Object.entries(headers)) {
        if (typeof value !== 'string') throw new ToolError(`Header ${key} must be a string`);
        if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) throw new ToolError(`Invalid header name "${key.slice(0, 40)}"`);
        if (/[\r\n]/.test(value)) throw new ToolError(`Invalid value for header ${key}`);
        if (!FORBIDDEN_HEADERS.has(key.toLowerCase())) out[key] = value;
    }
    return out;
}

/** The first MAX_RESPONSE_CHARS of the body, without reading more than needed. */
async function readExcerpt(response) {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    let more = false;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            size += value.length;
            if (size > MAX_RESPONSE_CHARS * 4) { more = true; break; }
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    return more && text.length <= MAX_RESPONSE_CHARS ? `${text}\n... [truncated]` : truncate(text, MAX_RESPONSE_CHARS);
}

export function createHttpTool({ environments = [], fetchImpl = fetch, env = process.env } = {}) {
    async function httpRequest(args) {
        let url = typeof args.url === 'string' ? args.url.trim() : '';
        if (!url) throw new ToolError('url is required');
        let method = String(args.method ?? 'GET').toUpperCase();
        if (args.body !== undefined && typeof args.body !== 'string') throw new ToolError('body must be a string');
        let body = args.body;
        if (body !== undefined && Buffer.byteLength(body) > MAX_BODY_BYTES) throw new ToolError(`body is larger than ${MAX_BODY_BYTES} bytes`);
        if (args.expect_status !== undefined && !Number.isInteger(args.expect_status)) throw new ToolError('expect_status must be an integer');
        let headers = cleanHeaders(args.headers);
        if ((method === 'GET' || method === 'HEAD') && body !== undefined) body = undefined;

        const started = Date.now();
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        const trail = [];
        let response;
        for (let hop = 0; ; hop++) {
            const refused = targetRefusal(url);
            if (refused) throw new ToolError(`Refused${hop ? ` (redirect to ${url.slice(0, 200)})` : ''}: ${refused}`);
            const verdict = checkRequest({ environments, method, url });
            if (!verdict.ok) throw new ToolError(`Refused${hop ? ` (redirect to ${url.slice(0, 200)})` : ''}: ${verdict.reason}`);
            try {
                response = await fetchImpl(url, { method, headers, body, redirect: 'manual', signal });
            } catch (error) {
                const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
                throw new ToolError(timedOut ? `Request timed out after ${TIMEOUT_MS / 1000}s` : `Request failed: ${error?.cause?.code ?? error?.code ?? error?.message ?? 'network error'}`);
            }
            const location = response.headers.get('location');
            if (![301, 302, 303, 307, 308].includes(response.status) || !location || hop >= MAX_HOPS) break;
            let next;
            try {
                next = new URL(location, url).href;
            } catch {
                break;
            }
            await response.body?.cancel().catch(() => {});
            trail.push(`${response.status} -> ${next}`);
            // 303, and 301/302 after a POST, turn into a GET without a body; 307/308 keep the request as it was.
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
                if (method !== 'HEAD') method = 'GET';
                body = undefined;
            }
            // Credentials never follow a redirect to another origin.
            if (new URL(next).origin !== new URL(url).origin) {
                headers = Object.fromEntries(Object.entries(headers).filter(([key]) => !['authorization', 'cookie'].includes(key.toLowerCase())));
            }
            url = next;
        }

        const excerpt = method === 'HEAD' ? '' : await readExcerpt(response).catch(() => '[body could not be read]');
        const shown = SHOWN_HEADERS.map((name) => [name, response.headers.get(name)]).filter(([, value]) => value).map(([name, value]) => `${name}: ${String(value).slice(0, 300)}`);
        const lines = [`${method} ${url}`, `status: ${response.status}${response.statusText ? ` ${response.statusText}` : ''} (${Date.now() - started} ms)`];
        if (args.expect_status !== undefined) lines.push(response.status === args.expect_status ? `expect_status ${args.expect_status}: OK` : `expect_status ${args.expect_status}: MISMATCH, got ${response.status}`);
        if (trail.length) lines.push(`redirects: ${trail.join(' | ')}`);
        lines.push(...shown, '', excerpt);
        return lines.join('\n').trimEnd();
    }
    return makeToolset([HTTP_REQUEST], { http_request: httpRequest }, { sanitize: (text) => redactSecrets(text, { env }) });
}
