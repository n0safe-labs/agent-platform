import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkRequest, parseEnvironments, readTestingConfig } from './env-policy.mjs';

const environments = parseEnvironments(JSON.stringify([
    { name: 'prod', kind: 'production', baseUrl: 'https://app.example.com', apiUrl: 'https://api.example.com/v1', writes: true },
    { name: 'stage', kind: 'staging', baseUrl: 'https://stage.example.com', writes: true },
    { name: 'prev', kind: 'preview', baseUrl: 'https://pr-1.example.com', writes: false },
]));

test('parseEnvironments keeps valid entries and ignores everything else without throwing', () => {
    assert.equal(environments.length, 3);
    assert.equal(environments[0].apiUrl, 'https://api.example.com/v1');
    assert.equal(environments[2].writes, false);
    for (const raw of [undefined, '', 'not json', '{}', '"x"', 'null', '[1,"a",null]']) assert.deepEqual(parseEnvironments(raw), []);
    const mixed = parseEnvironments(JSON.stringify([
        { name: 'a', kind: 'Not A Label!', baseUrl: 'https://a.test' },
        { name: '', kind: 'local', baseUrl: 'http://localhost:3000' },
        { name: 'b', kind: 'local', baseUrl: 'ftp://b.test' },
        { name: 'c', kind: 'local', baseUrl: 'https://u:p@c.test' },
        { name: 'd', kind: 'local', baseUrl: 'http://d.test', apiUrl: 'nope' },
        { name: 'ok', kind: 'local', baseUrl: 'http://localhost:3000', writes: 'yes' },
    ]));
    assert.deepEqual(mixed.map((entry) => entry.name), ['ok']);
    assert.equal(mixed[0].writes, false);
});

test('readTestingConfig: offered with environments or AGENT_TESTING=1 only', () => {
    assert.equal(readTestingConfig({}).enabled, false);
    assert.equal(readTestingConfig({ AGENT_TEST_ENVS: 'garbage' }).enabled, false);
    assert.equal(readTestingConfig({ AGENT_TESTING: '0' }).enabled, false);
    assert.equal(readTestingConfig({ AGENT_TESTING: '1' }).enabled, true);
    assert.deepEqual(readTestingConfig({ AGENT_TESTING: '1' }).environments, []);
    assert.equal(readTestingConfig({ AGENT_TEST_ENVS: JSON.stringify([{ name: 'p', kind: 'production', baseUrl: 'https://p.test' }]) }).enabled, true);
});

const check = (method, url) => checkRequest({ environments, method, url });

test('policy matrix: production is read-only, writes follow the flag, loopback is open', () => {
    assert.deepEqual(check('GET', 'https://app.example.com/x'), { ok: true, environment: 'prod' });
    assert.equal(check('head', 'https://api.example.com/v1/users').ok, true);
    assert.match(check('POST', 'https://app.example.com/x').reason, /production/);
    assert.equal(check('DELETE', 'https://api.example.com/v1/users/1').ok, false);
    assert.equal(check('POST', 'https://stage.example.com/api').ok, true);
    assert.equal(check('GET', 'https://pr-1.example.com/').ok, true);
    assert.match(check('POST', 'https://pr-1.example.com/').reason, /does not allow writes/);
    for (const host of ['localhost:3000', '127.0.0.1:8080', '[::1]:9000']) {
        assert.deepEqual(check('DELETE', `http://${host}/x`), { ok: true, environment: 'sandbox' });
    }
});

test('policy: look-alike hosts, other ports/schemes, credentials and odd schemes are refused', () => {
    for (const url of [
        'https://app.example.com.evil.io/',
        'https://evil-app.example.com/',
        'https://app.example.com@evil.io/',
        'https://app.example.com:8443/',
        'http://app.example.com/',
        'https://sub.app.example.com/',
        'https://localhost.evil.io/',
        'http://127.0.0.1.evil.io/',
        'https://other.test/',
    ]) assert.equal(check('GET', url).ok, false, url);
    assert.match(check('GET', 'https://user:pw@app.example.com/').reason, /credentials/);
    assert.match(check('GET', 'http://u:p@localhost:3000/').reason, /credentials/);
    for (const url of ['file:///etc/passwd', 'ftp://app.example.com/', 'javascript:alert(1)', 'data:text/html,hi', 'ws://localhost:1/', 'not a url', '']) {
        assert.equal(check('GET', url).ok, false, url);
    }
    assert.equal(check('GE T', 'https://app.example.com/').ok, false);
    assert.equal(checkRequest({ environments: [], method: 'GET', url: 'https://app.example.com/' }).ok, false);
});

test('policy: the strictest environment sharing an origin decides', () => {
    const shared = parseEnvironments(JSON.stringify([
        { name: 'a', kind: 'staging', baseUrl: 'https://x.test', writes: true },
        { name: 'b', kind: 'production', baseUrl: 'https://x.test', writes: true },
    ]));
    assert.equal(checkRequest({ environments: shared, method: 'POST', url: 'https://x.test/' }).ok, false);
});

test('any label is a valid kind, and endpoints count like the base address', () => {
    const open = parseEnvironments(JSON.stringify([
        { name: 'qa', kind: 'qa-eu', baseUrl: 'https://qa.example.com', writes: true, endpoints: [
            { name: 'admin', url: 'https://admin.qa.example.com/console', type: 'admin' },
            { name: 'bad', url: 'ftp://files.qa.example.com' },
            { name: 'creds', url: 'https://u:p@evil.test' },
            'nope',
        ] },
    ]));
    assert.equal(open.length, 1);
    assert.deepEqual(open[0].endpoints, [{ name: 'admin', url: 'https://admin.qa.example.com/console', type: 'admin' }]);
    assert.deepEqual(checkRequest({ environments: open, method: 'GET', url: 'https://admin.qa.example.com/x' }), { ok: true, environment: 'qa' });
    assert.equal(checkRequest({ environments: open, method: 'POST', url: 'https://admin.qa.example.com/x' }).ok, true);
    assert.equal(checkRequest({ environments: open, method: 'GET', url: 'https://files.qa.example.com/' }).ok, false);
    assert.equal(checkRequest({ environments: open, method: 'GET', url: 'https://admin.qa.example.com.evil.io/' }).ok, false);
});

test('protected environments are read-only whatever the kind or the writes flag', () => {
    const list = parseEnvironments(JSON.stringify([
        { name: 'demo', kind: 'customer-demo', baseUrl: 'https://demo.example.com', writes: true, protected: true, endpoints: [{ name: 'api', url: 'https://api.demo.example.com', type: 'api' }] },
    ]));
    assert.equal(list[0].writes, false);
    assert.equal(checkRequest({ environments: list, method: 'GET', url: 'https://api.demo.example.com/x' }).ok, true);
    assert.match(checkRequest({ environments: list, method: 'POST', url: 'https://api.demo.example.com/x' }).reason, /protected/);
    assert.equal(checkRequest({ environments: list, method: 'DELETE', url: 'https://demo.example.com/x' }).ok, false);
});
