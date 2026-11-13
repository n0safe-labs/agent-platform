import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEnvironments } from './env-policy.mjs';
import { createWebTools, decodeEntities, htmlToText, UNTRUSTED_NOTE } from './web-tools.mjs';
import { parseWebHosts } from './web-policy.mjs';

const PAGE = `<!doctype html><html><head><title>Guide &amp; FAQ</title><style>.x{color:red}</style><script>alert('SECRET-SCRIPT')</script></head>
<body><nav><a href="/home">NAVLINK</a></nav>
<h1>Welcome <em>home</em></h1>
<p>Some <strong>bold</strong> text with a <a href="/docs/start?x=1&amp;y=2">link</a> and <a href="javascript:evil()">bad</a> and <code>x &lt; y</code>.</p>
<ul><li>one</li><li>two</li></ul>
<pre><code>const a = 1;\nif (a &lt; 2) {}\n</code></pre>
<table><tr><th>Name</th><th>Qty</th></tr><tr><td>Pen</td><td>3</td></tr></table>
<img src="a.png" alt="A logo"><footer>FOOTERTEXT</footer></body></html>`;

test('decodeEntities handles named, decimal and hex entities and leaves unknown ones', () => {
    assert.equal(decodeEntities('a &amp; b &lt;c&gt; &#65;&#x42; &unknown; &#0;'), 'a & b <c> AB &unknown; ');
});

test('htmlToText: markdown keeps structure and drops script/style/nav/footer', () => {
    const { title, text } = htmlToText(PAGE, { baseUrl: 'https://example.com/a/b' });
    assert.equal(title, 'Guide & FAQ');
    assert.match(text, /^# Welcome home/);
    assert.match(text, /\*\*bold\*\*/);
    assert.match(text, /\[link\]\(https:\/\/example\.com\/docs\/start\?x=1&y=2\)/);
    assert.doesNotMatch(text, /javascript:/);
    assert.match(text, /bad/);
    assert.match(text, /`x < y`/);
    assert.match(text, /\n- one\n- two/);
    assert.match(text, /```\nconst a = 1;\nif \(a < 2\) \{\}\n```/);
    assert.match(text, /Name \| Qty \|\nPen \| 3 \|/);
    assert.match(text, /\[image: A logo\]/);
    for (const noise of ['SECRET-SCRIPT', 'NAVLINK', 'FOOTERTEXT', 'color:red']) assert.doesNotMatch(text, new RegExp(noise));
});

test('htmlToText: text format has no markers and prefers <main>', () => {
    const { text } = htmlToText(`<body><div>sidebar junk</div><main><h2>Title</h2><p>${'word '.repeat(60)}<a href="/x">here</a></p></main></body>`, { baseUrl: 'https://e.com/', markdown: false });
    assert.match(text, /^Title\n\nword/);
    assert.doesNotMatch(text, /sidebar|\[here\]|#/);
    assert.match(text, /here/);
});

const html = (body, headers = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const resolveTo = (map) => async (host) => map[host] ?? (() => { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); })();
const publicWeb = { mode: 'public', hosts: [] };

function tools(options) {
    const seen = [];
    const responses = options.responses ?? {};
    // Responses are single-use (a cloned stream cannot be cancelled on its own): give a function for bodies that are not read whole.
    const fetchImpl = async (url, init) => { seen.push({ url, init }); const next = responses[url]; if (!next) throw new Error(`unexpected ${url}`); return typeof next === 'function' ? next() : next.clone(); };
    const set = createWebTools({ web: publicWeb, resolve: resolveTo({ 'example.com': ['93.184.216.34'], 'evil.test': ['10.0.0.9'], 'other.test': ['93.184.216.35'] }), fetchImpl, ...options });
    return { call: (name, args) => set.call(name, JSON.stringify(args)), seen, set };
}

test('web_fetch returns labelled markdown with url, status and title, and sends no credentials', async () => {
    const { call, seen } = tools({ responses: { 'https://example.com/page': html(PAGE) } });
    const result = await call('web_fetch', { url: 'https://example.com/page' });
    assert.equal(result.ok, true);
    assert.ok(result.output.startsWith(UNTRUSTED_NOTE));
    assert.match(result.output, /url: https:\/\/example\.com\/page\nstatus: 200/);
    assert.match(result.output, /title: Guide & FAQ/);
    assert.match(result.output, /# Welcome/);
    assert.equal(seen[0].init.method, 'GET');
    assert.equal(seen[0].init.credentials, 'omit');
    assert.deepEqual(Object.keys(seen[0].init.headers).filter((key) => /cookie|authorization/i.test(key)), []);
});

test('web_fetch truncates with a continuation hint and offset continues', async () => {
    const big = `<html><body><p>${'abcdefghij '.repeat(3000)}</p></body></html>`;
    const { call } = tools({ responses: { 'https://example.com/big': html(big) } });
    const first = await call('web_fetch', { url: 'https://example.com/big', format: 'text', max_chars: 1000 });
    assert.match(first.output, /\[truncated: showing characters 0-1000 of 32999\. Call web_fetch again with offset=1000/);
    const second = await call('web_fetch', { url: 'https://example.com/big', format: 'text', max_chars: 1000, offset: 1000 });
    assert.match(second.output, /showing characters 1000-2000/);
    const last = await call('web_fetch', { url: 'https://example.com/big', format: 'text', max_chars: 40000, offset: 32000 });
    assert.doesNotMatch(last.output, /truncated:/);
    assert.equal((await call('web_fetch', { url: 'https://example.com/big', offset: 99999 })).ok, false);
    assert.equal((await call('web_fetch', { url: 'https://example.com/big', format: 'pdf' })).ok, false);
    assert.equal((await call('web_fetch', { url: 'https://example.com/big', max_chars: 'many' })).ok, false);
    const capped = await call('web_fetch', { url: 'https://example.com/big', format: 'raw', max_chars: 10_000_000 });
    assert.ok(capped.output.length < 43_000);
});

test('web_fetch refuses blocked URLs and every redirect hop is checked again', async () => {
    const redirect = (to, status = 302) => new Response(null, { status, headers: { location: to } });
    const { call, seen } = tools({ responses: {
        'https://example.com/r1': redirect('/r2'),
        'https://example.com/r2': redirect('https://other.test/final', 301),
        'https://other.test/final': html('<p>done</p>'),
        'https://example.com/to-private': redirect('http://evil.test/'),
        'https://example.com/to-meta': redirect('http://169.254.169.254/latest/meta-data/'),
        'https://example.com/loop': () => redirect('/loop'),
    } });
    const ok = await call('web_fetch', { url: 'https://example.com/r1', format: 'text' });
    assert.equal(ok.ok, true);
    assert.match(ok.output, /url: https:\/\/other\.test\/final/);
    assert.match(ok.output, /redirects: 302 -> https:\/\/example\.com\/r2 \| 301 -> https:\/\/other\.test\/final/);
    for (const url of ['http://localhost:3000/', 'http://127.0.0.1/', 'https://evil.test/', 'file:///etc/passwd', 'https://u:p@example.com/']) {
        const refused = await call('web_fetch', { url });
        assert.equal(refused.ok, false, url);
        assert.match(refused.output, /^Refused/);
    }
    const hop = await call('web_fetch', { url: 'https://example.com/to-private' });
    assert.match(hop.output, /^Refused \(redirect to http:\/\/evil\.test\/\)/);
    assert.match((await call('web_fetch', { url: 'https://example.com/to-meta' })).output, /^Refused \(redirect/);
    assert.match((await call('web_fetch', { url: 'https://example.com/loop' })).output, /Too many redirects/);
    assert.ok(!seen.some((entry) => entry.url.includes('evil.test') || entry.url.includes('169.254')), 'a refused URL is never requested');
});

test('web_fetch: binary types are refused, json and plain text come back as they are, the body is capped at 2 MB', async () => {
    const { call } = tools({ responses: {
        'https://example.com/img': () => new Response('xx', { headers: { 'content-type': 'image/png' } }),
        'https://example.com/data': () => new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }),
        'https://example.com/huge': () => new Response('x'.repeat(2_100_000), { headers: { 'content-type': 'text/plain' } }),
    } });
    assert.match((await call('web_fetch', { url: 'https://example.com/img' })).output, /not a text document/);
    assert.match((await call('web_fetch', { url: 'https://example.com/data' })).output, /\{"a":1\}/);
    const huge = await call('web_fetch', { url: 'https://example.com/huge', format: 'raw', max_chars: 500 });
    assert.match(huge.output, /download stopped at 2000000 bytes/);
});

test('web_fetch reaches registered environments (private) and localhost only when testing', async () => {
    const environments = parseEnvironments(JSON.stringify([{ name: 'stage', kind: 'staging', baseUrl: 'http://10.0.0.7:3000' }]));
    const responses = { 'http://10.0.0.7:3000/': html('<p>stage</p>'), 'http://localhost:3000/': html('<p>local</p>') };
    const off = tools({ environments, responses });
    assert.match((await off.call('web_fetch', { url: 'http://10.0.0.7:3000/' })).output, /stage/);
    assert.equal((await off.call('web_fetch', { url: 'http://localhost:3000/' })).ok, false);
    const on = tools({ environments, responses, sandbox: true });
    assert.match((await on.call('web_fetch', { url: 'http://localhost:3000/' })).output, /local/);
});

test('web_fetch in allowlist mode and with the web off', async () => {
    const allow = createWebTools({ web: { mode: 'allowlist', hosts: parseWebHosts('docs.example.com') }, fetchImpl: async () => html('<p>hi</p>') });
    assert.equal(JSON.parse(JSON.stringify(allow.names)).includes('web_fetch'), true);
    assert.equal((await allow.call('web_fetch', '{"url":"https://docs.example.com/"}')).ok, true);
    assert.equal((await allow.call('web_fetch', '{"url":"https://example.com/"}')).ok, false);
    const off = createWebTools({ web: { mode: 'off', hosts: [] } });
    assert.deepEqual(off.names, []);
    assert.deepEqual(off.definitions, []);
});

test('web_search is offered only with a search url and returns at most 8 labelled results', async () => {
    assert.deepEqual(createWebTools({ web: publicWeb }).names, ['web_fetch']);
    const seen = [];
    const results = Array.from({ length: 12 }, (_, i) => ({ title: `Title ${i}`, url: `https://r${i}.example.com/`, content: `snippet ${i}\n${'z'.repeat(500)}` }));
    const searchFetch = async (url, init) => { seen.push({ url, init }); return Response.json({ results }); };
    const set = createWebTools({ web: { mode: 'off', hosts: [] }, searchUrl: 'http://searx.internal:8080/', searchFetch });
    assert.deepEqual(set.names, ['web_search']);
    const out = await set.call('web_search', JSON.stringify({ query: 'node test runner', limit: 50 }));
    assert.equal(out.ok, true);
    assert.equal(seen[0].url, 'http://searx.internal:8080/search?q=node+test+runner&format=json');
    assert.ok(out.output.startsWith(UNTRUSTED_NOTE));
    assert.match(out.output, /1\. Title 0\n   https:\/\/r0\.example\.com\/\n   snippet 0 z+/);
    assert.match(out.output, /8\. Title 7/);
    assert.doesNotMatch(out.output, /9\. Title 8/);
    assert.equal((await set.call('web_search', '{"query":"  "}')).ok, false);
    const failing = createWebTools({ searchUrl: 'http://searx:8080', searchFetch: async () => new Response('nope', { status: 500 }) });
    assert.match((await failing.call('web_search', '{"query":"x"}')).output, /answered 500/);
    const notJson = createWebTools({ searchUrl: 'http://searx:8080', searchFetch: async () => new Response('<html>') });
    assert.match((await notJson.call('web_search', '{"query":"x"}')).output, /JSON/);
    const none = createWebTools({ searchUrl: 'http://searx:8080', searchFetch: async () => Response.json({ results: [] }) });
    assert.match((await none.call('web_search', '{"query":"x"}')).output, /No results/);
});
