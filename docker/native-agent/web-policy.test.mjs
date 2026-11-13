import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { parseEnvironments } from './env-policy.mjs';
import { checkAccess, checkWebUrl, createPinnedFetch, isBlockedAddress, isInternalHostname, parseWebHosts, readWebConfig } from './web-policy.mjs';

const resolveTo = (map) => async (host) => {
    if (!(host in map)) throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
    return map[host];
};

test('readWebConfig: off by default, unknown modes are off, hosts and search url are parsed', () => {
    assert.deepEqual(readWebConfig({}), { mode: 'off', hosts: [], searchUrl: '' });
    assert.equal(readWebConfig({ AGENT_WEB_MODE: 'everything' }).mode, 'off');
    const config = readWebConfig({ AGENT_WEB_MODE: 'Allowlist', AGENT_WEB_HOSTS: 'Docs.Example.com, *.api.dev, host:8081, bad host, :1', AGENT_SEARCH_URL: 'http://searx:8080' });
    assert.equal(config.mode, 'allowlist');
    assert.deepEqual(config.hosts, [{ host: 'docs.example.com', port: null }, { host: 'api.dev', port: null }, { host: 'host', port: 8081 }]);
    assert.equal(config.searchUrl, 'http://searx:8080/');
    assert.equal(readWebConfig({ AGENT_SEARCH_URL: 'file:///etc' }).searchUrl, '');
    assert.deepEqual(parseWebHosts('x:99999'), []);
});

test('isBlockedAddress covers private, loopback, link-local, metadata, mapped and reserved ranges', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.127.255.255', '169.254.169.254', '0.0.0.0', '224.0.0.1', '255.255.255.255',
        '::', '::1', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '64:ff9b::7f00:1', '2002:7f00:1::1', '[::1]', 'not an ip']) {
        assert.equal(isBlockedAddress(address), true, address);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.255.255', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2001:db8::1']) {
        assert.equal(isBlockedAddress(address), false, address);
    }
});

test('isInternalHostname', () => {
    for (const host of ['localhost', 'a.localhost', 'printer.local', 'svc.internal', 'host.docker.internal', 'intranet', 'db', 'localhost.']) assert.equal(isInternalHostname(host), true, host);
    for (const host of ['example.com', 'a.b.example.org', '127.0.0.1', '[::1]']) assert.equal(isInternalHostname(host), false, host);
});

test('public mode: URL shape rules', async () => {
    const options = { mode: 'public', resolve: resolveTo({ 'example.com': ['93.184.216.34'] }) };
    assert.equal((await checkWebUrl('https://example.com/a?b=1', options)).ok, true);
    assert.equal((await checkWebUrl('http://example.com:8080/', options)).ok, true);
    assert.equal((await checkWebUrl('https://example.com:8443/', options)).ok, true);
    assert.match((await checkWebUrl('https://example.com:22/', options)).reason, /Port 22/);
    assert.match((await checkWebUrl('ftp://example.com/', options)).reason, /Only http/);
    assert.match((await checkWebUrl('https://u:p@example.com/', options)).reason, /credentials/);
    assert.match((await checkWebUrl('not a url', options)).reason, /Invalid/);
    assert.equal((await checkWebUrl('https://example.com/', { mode: 'off' })).ok, false);
    // The list is ignored in public mode, including its ports.
    assert.equal((await checkWebUrl('https://example.com:9999/', { ...options, hosts: parseWebHosts('example.com:9999') })).ok, false);
});

test('public mode refuses private literals, odd encodings, internal names and rebinding answers', async () => {
    const options = { mode: 'public', resolve: resolveTo({ 'evil.example.com': ['93.184.216.34', '10.0.0.5'], 'meta.example.com': ['169.254.169.254'], 'six.example.com': ['::ffff:127.0.0.1'], 'ok.example.com': ['93.184.216.34'], 'empty.example.com': [] }) };
    for (const url of ['http://127.0.0.1/', 'http://127.1/', 'http://0x7f.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/', 'http://192.168.0.1/', 'http://100.64.1.1/', 'http://localhost/', 'http://app.localhost/', 'http://printer.local/', 'http://db.internal/', 'http://host.docker.internal/', 'http://intranet/', 'http://[fe80::1]/', 'http://[fd00::1]/', 'http://0.0.0.0/']) {
        assert.equal((await checkWebUrl(url, options)).ok, false, url);
    }
    assert.match((await checkWebUrl('https://evil.example.com/', options)).reason, /resolves to a private/);
    assert.match((await checkWebUrl('https://meta.example.com/', options)).reason, /169\.254/);
    assert.equal((await checkWebUrl('https://six.example.com/', options)).ok, false);
    assert.equal((await checkWebUrl('https://empty.example.com/', options)).ok, false);
    assert.match((await checkWebUrl('https://nx.example.com/', options)).reason, /Could not resolve/);
    assert.equal((await checkWebUrl('https://ok.example.com/', options)).ok, true);
    assert.equal((await checkWebUrl('http://8.8.8.8/', options)).ok, true);
});

test('allowlist mode: only listed hosts and subdomains, ports from the list', async () => {
    const options = { mode: 'allowlist', hosts: parseWebHosts('docs.example.com, intranet.corp:8081') };
    assert.equal((await checkWebUrl('https://docs.example.com/x', options)).ok, true);
    assert.equal((await checkWebUrl('https://a.b.docs.example.com/x', options)).ok, true);
    assert.equal((await checkWebUrl('https://notdocs.example.com/', options)).ok, false);
    assert.equal((await checkWebUrl('https://docs.example.com.evil.io/', options)).ok, false);
    assert.equal((await checkWebUrl('https://example.com/', options)).ok, false);
    assert.equal((await checkWebUrl('https://docs.example.com:3000/', options)).ok, false);
    assert.equal((await checkWebUrl('http://intranet.corp:8081/', options)).ok, true, 'an operator may name an internal host and port');
    assert.equal((await checkWebUrl('http://intranet.corp:8082/', options)).ok, false);
    assert.equal((await checkWebUrl('http://169.254.169.254/', { mode: 'allowlist', hosts: parseWebHosts('169.254.169.254') })).ok, false, 'metadata is never allowed');
    assert.equal((await checkWebUrl('https://docs.example.com/', { mode: 'allowlist', hosts: 'docs.example.com' })).ok, true, 'a raw list string works too');
});

test('checkAccess: environments and sandbox keep working, even private, and the web adds to them', async () => {
    const environments = parseEnvironments(JSON.stringify([{ name: 'stage', kind: 'staging', baseUrl: 'http://10.0.0.7:3000', writes: true }]));
    const base = { environments, web: { mode: 'public' }, resolve: resolveTo({ 'example.com': ['93.184.216.34'] }) };
    const env = await checkAccess({ ...base, url: 'http://10.0.0.7:3000/api', method: 'POST' });
    assert.deepEqual([env.ok, env.via, env.pin], [true, 'environment', false]);
    // Same host on another port is not the registered origin, so it is a private address.
    assert.equal((await checkAccess({ ...base, url: 'http://10.0.0.7:3001/' })).ok, false);
    assert.equal((await checkAccess({ ...base, url: 'http://localhost:3000/' })).ok, false, 'localhost needs the testing sandbox');
    const sandbox = await checkAccess({ ...base, sandbox: true, url: 'http://localhost:3000/' });
    assert.deepEqual([sandbox.ok, sandbox.via], [true, 'sandbox']);
    const web = await checkAccess({ ...base, url: 'https://example.com/' });
    assert.deepEqual([web.ok, web.via, web.pin], [true, 'web', true]);
    assert.match((await checkAccess({ ...base, url: 'https://example.com/', method: 'POST' })).reason, /Only GET and HEAD/);
    // With the web off the old reason is kept.
    assert.match((await checkAccess({ environments, url: 'https://example.com/' })).reason, /not one of the environments/);
    assert.equal((await checkAccess({ environments, url: 'http://localhost/', sandbox: true })).ok, true);
});

test('the pinned fetch connects to the vetted address and refuses blocked ones at connect time', async () => {
    const server = http.createServer((request, response) => { response.setHeader('x-host', String(request.headers.host)); response.setHeader('set-cookie', ['a=1', 'b=2']); response.end('hello'); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
        // A name that "resolves" to loopback is what a rebinding attack looks like: refused by default...
        const strict = createPinnedFetch({ resolve: async () => ['127.0.0.1'] });
        await assert.rejects(strict(`http://rebind.example.com:${port}/`), (error) => error.code === 'EBLOCKED');
        await assert.rejects(strict(`http://127.0.0.1:${port}/`), (error) => error.code === 'EBLOCKED');
        // ...and when the check passes, the connection goes to the resolved address with the hostname in Host.
        const lenient = createPinnedFetch({ resolve: async () => ['127.0.0.1'], isBlocked: () => false });
        const response = await lenient(`http://pinned.example.com:${port}/x`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('x-host'), `pinned.example.com:${port}`);
        assert.equal(response.headers.getSetCookie().length, 2);
        assert.equal(await response.text(), 'hello');
        // A name that is not vetted at connect time fails even if it passed an earlier check: it is re-resolved.
        let answers = ['93.184.216.34'];
        const flipping = createPinnedFetch({ resolve: async () => answers, isBlocked: (a) => a.startsWith('10.') });
        answers = ['10.0.0.1'];
        await assert.rejects(flipping(`http://flip.example.com:${port}/`), (error) => error.code === 'EBLOCKED');
    } finally {
        server.close();
    }
});
