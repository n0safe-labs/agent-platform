import { test } from 'node:test';
import assert from 'node:assert/strict';
import plugin, { buildPageUrl, buildSearchUrl, parseHits, parsePage } from './index.mjs';

test('buildSearchUrl encodes the query and bounds the limit', () => {
    const url = new URL(buildSearchUrl('https://w.example.com/api/search', 'a&b=c d', 500, 'OPS'));
    assert.equal(url.searchParams.get('q'), 'a&b=c d');
    assert.equal(url.searchParams.get('limit'), '50');
    assert.equal(url.searchParams.get('space'), 'OPS');
    assert.equal(new URL(buildSearchUrl('https://w.example.com/s', 'x', 0)).searchParams.get('limit'), '5');
});

test('buildPageUrl encodes ids so they cannot change the path', () => {
    assert.equal(buildPageUrl('https://w.example.com/pages/{id}', '../admin?x=1'), 'https://w.example.com/pages/..%2Fadmin%3Fx%3D1');
    assert.equal(buildPageUrl('https://w.example.com/pages/{id}', ''), null);
});

test('parseHits tolerates shapes and drops bad entries', () => {
    const hits = parseHits({ results: [{ id: 7, title: 'T', snippet: 's', url: 'javascript:alert(1)' }, { id: 'x' }, { title: 'no id' }, { id: 'ok', title: 'Ok', url: 'https://w/ok', score: 0.5 }] });
    assert.deepEqual(hits.map((h) => h.uri), ['7', 'ok']);
    assert.equal(hits[0].url, undefined);
    assert.equal(hits[1].score, 0.5);
    assert.deepEqual(parseHits(null), []);
});

test('parsePage requires a body and caps it', () => {
    assert.equal(parsePage({ title: 'x' }, 'u'), null);
    assert.equal(parsePage({ body: 'y'.repeat(300000) }, 'u').body.length, 200000);
});

test('search and read use ctx.fetch with the bearer token', async () => {
    const calls = [];
    const ctx = {
        config: { searchUrl: 'https://w.example.com/search', pageUrl: 'https://w.example.com/pages/{id}' },
        secret: (key) => (key === 'token' ? 'tok-123' : undefined),
        fetch: async (url, init) => {
            calls.push({ url, auth: init.headers.authorization });
            return url.includes('/pages/') ? (url.endsWith('/gone') ? { status: 404, ok: false } : { status: 200, ok: true, json: async () => ({ body: 'hello', title: 'P' }) }) : { status: 200, ok: true, json: async () => ({ results: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] }) };
        },
    };
    assert.equal((await plugin.search(ctx, { space: 'OPS' }, 'deploy', { limit: 1 })).length, 1);
    assert.equal((await plugin.read(ctx, {}, 'a')).body, 'hello');
    assert.equal(await plugin.read(ctx, {}, 'gone'), null);
    assert.ok(calls.every((c) => c.auth === 'Bearer tok-123'));
    assert.match(calls[0].url, /space=OPS/);
});
