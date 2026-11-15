import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { parseEnvironments } from './env-policy.mjs';
import { createHttpTool, MAX_RESPONSE_CHARS } from './http-tool.mjs';

let server;
let base;
const seen = [];
before(async () => {
    server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
            if (req.url === '/hello') { res.setHeader('content-type', 'text/plain'); return res.end('hello world'); }
            if (req.url === '/missing') { res.statusCode = 404; return res.end('nope'); }
            if (req.url === '/big') return res.end('x'.repeat(200_000));
            if (req.url === '/slow') return;
            if (req.url === '/to-hello') { res.statusCode = 302; res.setHeader('location', '/hello'); return res.end(); }
            if (req.url === '/to-evil') { res.statusCode = 302; res.setHeader('location', 'https://evil.example.org/steal'); return res.end(); }
            if (req.url === '/loop') { res.statusCode = 302; res.setHeader('location', '/loop'); return res.end(); }
            if (req.url === '/post-redirect') { res.statusCode = 303; res.setHeader('location', '/hello'); return res.end(); }
            res.end('ok');
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const tool = (environments = []) => createHttpTool({ environments });
const run = (t, args) => t.call('http_request', JSON.stringify(args));

test('GET against the sandbox returns status, headers, body and timing; HTTP errors are not failures', async () => {
    const t = tool();
    const ok = await run(t, { url: `${base}/hello`, expect_status: 200 });
    assert.equal(ok.ok, true);
    assert.match(ok.output, /status: 200/);
    assert.match(ok.output, /content-type: text\/plain/);
    assert.match(ok.output, /expect_status 200: OK/);
    assert.match(ok.output, /hello world/);
    const missing = await run(t, { url: `${base}/missing`, expect_status: 200 });
    assert.equal(missing.ok, true);
    assert.match(missing.output, /status: 404/);
    assert.match(missing.output, /MISMATCH/);
});

test('writes to the sandbox work: method, headers (Authorization, Cookie) and body are sent; Host is dropped', async () => {
    seen.length = 0;
    const result = await run(tool(), { method: 'post', url: `${base}/x`, headers: { Authorization: 'Bearer t', Cookie: 'a=b', Host: 'evil', 'content-type': 'application/json' }, body: '{"a":1}' });
    assert.equal(result.ok, true);
    const got = seen.at(-1);
    assert.equal(got.method, 'POST');
    assert.equal(got.body, '{"a":1}');
    assert.equal(got.headers.authorization, 'Bearer t');
    assert.equal(got.headers.cookie, 'a=b');
    assert.notEqual(got.headers.host, 'evil');
});

test('the response is cut to 20 KB', async () => {
    const result = await run(tool(), { url: `${base}/big` });
    assert.ok(result.output.length < MAX_RESPONSE_CHARS + 600);
    assert.match(result.output, /omitted|truncated/);
});

test('allowed redirects are followed; a redirect to a disallowed origin is refused; loops stop', async () => {
    const t = tool();
    const followed = await run(t, { url: `${base}/to-hello` });
    assert.match(followed.output, /hello world/);
    assert.match(followed.output, /redirects: 302/);
    seen.length = 0;
    const evil = await run(t, { url: `${base}/to-evil`, headers: { Authorization: 'secret' } });
    assert.equal(evil.ok, false);
    assert.match(evil.output, /Refused \(redirect to https:\/\/evil\.example\.org/);
    assert.equal(seen.length, 1);
    const loop = await run(t, { url: `${base}/loop` });
    assert.equal(loop.ok, true);
    assert.match(loop.output, /status: 302/);
    assert.equal(seen.filter((entry) => entry.url === '/loop').length, 4);
    const post = await run(t, { method: 'POST', url: `${base}/post-redirect`, body: 'x' });
    assert.match(post.output, /GET http:\/\/127\.0\.0\.1:\d+\/hello/);
});

test('policy refusals are ToolErrors with the reason, without sending anything (injected fetch)', async () => {
    const environments = parseEnvironments(JSON.stringify([
        { name: 'prod', kind: 'production', baseUrl: 'https://app.example.com', writes: true },
        { name: 'stage', kind: 'staging', baseUrl: 'https://stage.example.com', writes: true },
    ]));
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push([url, init.method, init.redirect]); return new Response('fine', { status: 200 }); };
    const t = createHttpTool({ environments, fetchImpl });
    const refused = [
        { method: 'POST', url: 'https://app.example.com/x' },
        { url: 'https://app.example.com.evil.io/' },
        { url: 'https://u:p@stage.example.com/' },
        { url: 'file:///etc/passwd' },
        { url: 'https://somewhere.else/' },
    ];
    for (const args of refused) {
        const result = await run(t, args);
        assert.equal(result.ok, false, JSON.stringify(args));
        assert.match(result.output, /^Refused/);
    }
    assert.equal(calls.length, 0);
    assert.equal((await run(t, { url: 'https://app.example.com/health' })).ok, true);
    assert.equal((await run(t, { method: 'POST', url: 'https://stage.example.com/api', body: '{}' })).ok, true);
    assert.deepEqual(calls.map((call) => [call[1], call[2]]), [['GET', 'manual'], ['POST', 'manual']]);
});

test('argument validation', async () => {
    const t = tool();
    assert.match((await run(t, {})).output, /url is required/);
    assert.match((await run(t, { url: `${base}/`, body: 'x'.repeat(100_001), method: 'POST' })).output, /larger than/);
    assert.match((await run(t, { url: `${base}/`, headers: { a: 1 } })).output, /must be a string/);
    assert.match((await run(t, { url: `${base}/`, expect_status: 'x' })).output, /integer/);
    assert.equal((await t.call('http_request', '{bad')).ok, false);
    assert.equal((await t.call('nope', '{}')).ok, false);
});

test('network failure is reported, not thrown', async () => {
    const t = createHttpTool({ fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } });
    const result = await run(t, { url: 'http://localhost:1/' });
    assert.equal(result.ok, false);
    assert.match(result.output, /ECONNREFUSED/);
});
