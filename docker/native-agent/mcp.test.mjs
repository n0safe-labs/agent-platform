import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { connectMcpServers, mcpToolName, mergeTools, parseMcpServers } from './mcp.mjs';

/** Minimal JSON-RPC-over-HTTP MCP server: initialize, notifications/initialized, tools/list, tools/call. */
async function fakeServer({ tools = [], behaviors = {}, failInit = false, sse = false } = {}) {
    const calls = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
            const message = JSON.parse(body);
            calls.push({ headers: req.headers, message });
            if (message.method === 'notifications/initialized') {
                res.writeHead(202).end();
                return;
            }
            if (message.method === 'initialize' && failInit) {
                res.writeHead(500, { 'content-type': 'text/plain' }).end('broken');
                return;
            }
            let result = {};
            if (message.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } };
            if (message.method === 'tools/list') result = { tools };
            if (message.method === 'tools/call') {
                const behavior = behaviors[message.params.name] ?? {};
                const content = [{ type: 'text', text: behavior.text ?? `echo: ${JSON.stringify(message.params.arguments)}` }];
                if (behavior.extra) content.push(behavior.extra);
                result = behavior.isError ? { isError: true, content } : { content };
            }
            const payload = JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
            if (sse) {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                res.end(`event: message\ndata: ${payload}\n\n`);
            } else {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(payload);
            }
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return { url: `http://127.0.0.1:${port}/mcp`, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('MCP tools are named, dispatched and their text output returned', async () => {
    const server = await fakeServer({
        tools: [
            { name: 'echo', description: 'Echo back', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
            { name: 'boom' },
        ],
        behaviors: { echo: { text: 'hi there' }, boom: { isError: true, text: 'kaboom' } },
    });
    try {
        const mcp = await connectMcpServers([{ name: 'alpha', url: server.url }]);
        assert.deepEqual(mcp.names.sort(), ['mcp__alpha__boom', 'mcp__alpha__echo']);
        assert.equal(mcp.definitions.length, 2);

        const definition = mcp.definitions.find((entry) => entry.function.name === 'mcp__alpha__echo').function;
        assert.equal(definition.description, 'Echo back');
        assert.deepEqual(definition.parameters, { type: 'object', properties: { text: { type: 'string' } } });

        assert.deepEqual(await mcp.call('mcp__alpha__echo', JSON.stringify({ text: 'yo' })), { ok: true, output: 'hi there' });
        const dispatched = server.calls.find((entry) => entry.message.method === 'tools/call');
        assert.equal(dispatched.message.params.name, 'echo');
        assert.deepEqual(dispatched.message.params.arguments, { text: 'yo' });

        assert.deepEqual(await mcp.call('mcp__alpha__boom', '{}'), { ok: false, output: 'kaboom' });
        assert.equal(server.calls.find((entry) => entry.message.method === 'notifications/initialized').message.id, undefined);
        assert.equal(server.calls[0].headers.authorization, undefined);
    } finally {
        await server.close();
    }
});

test('a token is sent as a bearer header', async () => {
    const server = await fakeServer({ tools: [{ name: 't' }] });
    try {
        await connectMcpServers([{ name: 'secure', url: server.url, token: 'sekret' }]);
        assert.equal(server.calls[0].headers.authorization, 'Bearer sekret');
    } finally {
        await server.close();
    }
});

test('SSE answers are read and non-text content is JSON-stringified', async () => {
    const server = await fakeServer({
        tools: [{ name: 'sse' }],
        sse: true,
        behaviors: { sse: { text: 'from sse', extra: { type: 'json', value: { a: 1 } } } },
    });
    try {
        const mcp = await connectMcpServers([{ name: 's', url: server.url }]);
        const out = await mcp.call('mcp__s__sse', '{}');
        assert.equal(out.ok, true);
        assert.match(out.output, /from sse/);
        assert.match(out.output, /\{"type":"json","value":\{"a":1\}\}/);
    } finally {
        await server.close();
    }
});

test('output is truncated to 4000 characters', async () => {
    const server = await fakeServer({ tools: [{ name: 'big' }], behaviors: { big: { text: 'x'.repeat(5000) } } });
    try {
        const mcp = await connectMcpServers([{ name: 's', url: server.url }]);
        assert.equal((await mcp.call('mcp__s__big', '{}')).output.length, 4000);
    } finally {
        await server.close();
    }
});

test('a server that fails initialization is skipped and the rest still load', async () => {
    const broken = await fakeServer({ failInit: true });
    const good = await fakeServer({ tools: [{ name: 't' }], behaviors: { t: { text: 'ok' } } });
    try {
        const mcp = await connectMcpServers([
            { name: 'broken', url: broken.url },
            { name: 'good', url: good.url },
        ]);
        assert.deepEqual(mcp.names, ['mcp__good__t']);
        assert.equal(mcp.definitions.length, 1);
        assert.deepEqual(await mcp.call('mcp__good__t', '{}'), { ok: true, output: 'ok' });
        assert.deepEqual(await mcp.call('mcp__missing__t', '{}'), { ok: false, output: 'Unknown tool "mcp__missing__t"' });
    } finally {
        await broken.close();
        await good.close();
    }
});

test('an unreachable server never fails the run', async () => {
    const mcp = await connectMcpServers([{ name: 'down', url: 'http://127.0.0.1:1/mcp' }], { timeoutMs: 500 });
    assert.deepEqual(mcp.definitions, []);
    assert.deepEqual(mcp.names, []);
});

test('AGENT_MCP_SERVERS parsing ignores invalid and duplicate entries', () => {
    assert.deepEqual(parseMcpServers(undefined), []);
    assert.deepEqual(parseMcpServers(''), []);
    assert.deepEqual(parseMcpServers('not json'), []);
    assert.deepEqual(parseMcpServers('{}'), []);
    assert.deepEqual(
        parseMcpServers(JSON.stringify([
            { name: 'ok', url: 'https://mcp.example/mcp', token: 't' },
            { name: 'ok', url: 'https://duplicate.example/mcp' },
            { name: 'bad name', url: 'https://bad.example/mcp' },
            { name: 'ftp', url: 'ftp://bad.example/mcp' },
            { name: 'nourl' },
            { name: 'badtoken', url: 'https://x.example/mcp', token: 5 },
            { name: 'headed', url: 'https://headed.example/mcp', headers: { 'X-Tenant': 'acme', 'Bad Header': 'x' } },
            'junk',
        ])),
        [
            { name: 'ok', url: 'https://mcp.example/mcp', token: 't' },
            { name: 'headed', url: 'https://headed.example/mcp', headers: { 'X-Tenant': 'acme' } },
        ],
    );
});

test('long MCP tool names stay at or under 64 characters and remain unique', () => {
    const used = new Set();
    const first = mcpToolName('server', 'a'.repeat(120), used);
    const second = mcpToolName('server', `${'a'.repeat(119)}b`, used);
    const repeated = mcpToolName('server', 'a'.repeat(120), used);
    for (const name of [first, second, repeated]) {
        assert.ok(name.length <= 64, name);
        assert.match(name, /^mcp__server__/);
    }
    assert.equal(new Set([first, second, repeated]).size, 3);
});

test('mergeTools routes mcp__ names to MCP and everything else to the base tools', async () => {
    const base = {
        definitions: [{ type: 'function', function: { name: 'read_file' } }],
        names: ['read_file'],
        call: async (name) => ({ ok: true, output: `base:${name}` }),
    };
    const mcp = {
        definitions: [{ type: 'function', function: { name: 'mcp__a__t' } }],
        names: ['mcp__a__t'],
        call: async (name) => ({ ok: true, output: `mcp:${name}` }),
    };
    const merged = mergeTools(base, mcp);
    assert.equal(merged.definitions.length, 2);
    assert.deepEqual(merged.names, ['read_file', 'mcp__a__t']);
    assert.equal((await merged.call('read_file', '{}')).output, 'base:read_file');
    assert.equal((await merged.call('mcp__a__t', '{}')).output, 'mcp:mcp__a__t');
    assert.equal(mergeTools(base, { definitions: [], names: [] }), base);
});
