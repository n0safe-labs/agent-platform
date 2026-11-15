import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { parseEnvironments } from './env-policy.mjs';
import { createBrowserTools, createTestingTools, formatSnapshot, MAX_SNAPSHOT_CHARS, MAX_TEXT_CHARS, safeName } from './browser-tool.mjs';
import { parseWebHosts } from './web-policy.mjs';
import { createTools } from './tools.mjs';

const environments = parseEnvironments(JSON.stringify([{ name: 'stage', kind: 'staging', baseUrl: 'https://stage.example.com', writes: false }]));

/** A fake playwright chromium: records what was asked and lets a test drive the route handler and page events. */
function fakeChromium() {
    const fake = { calls: [], launched: null, closed: false, clicks: [], fills: [], handlers: {}, route: null, current: 'about:blank', snapshot: { title: 'Home', text: 'Welcome', elements: [{ index: 1, tag: 'a', text: 'Login', href: '/login' }] } };
    const page = {
        on: (event, fn) => { fake.handlers[event] = fn; },
        setDefaultTimeout() {},
        async goto(url) { fake.current = url; return { status: () => 200 }; },
        url: () => fake.current,
        title: async () => 'Home',
        evaluate: async (script) => (typeof script === 'function' ? 'Welcome' : fake.snapshot),
        click: async (selector) => { fake.clicks.push(selector); },
        fill: async (selector, value) => { fake.fills.push([selector, value]); },
        screenshot: async ({ path: file }) => { await import('node:fs/promises').then((fs) => fs.writeFile(file, 'png')); },
        waitForLoadState: async () => {},
        waitForSelector: async (selector) => { fake.calls.push(['waitForSelector', selector]); if (selector === '#never') throw new Error('Timeout 5000ms exceeded'); },
        waitForTimeout: async (ms) => { fake.calls.push(['waitForTimeout', ms]); },
        keyboard: { press: async (key) => { fake.calls.push(['press', key]); } },
        selectOption: async (selector, value) => { fake.calls.push(['select', selector, value]); if (typeof value === 'string' && value === 'Label only') throw new Error('no option with that value'); return [typeof value === 'string' ? value : 'v1']; },
        goBack: async () => { fake.calls.push(['back']); return fake.nothingBack ? null : {}; },
        locator: (selector) => ({ first: () => ({ innerText: async () => (selector === '#long' ? 'y'.repeat(40_000) : `text of ${selector}`) }) }),
    };
    fake.chromium = {
        launch: async (options) => {
            fake.launched = options;
            return { newContext: async () => ({ route: async (pattern, handler) => { fake.route = handler; }, newPage: async () => page }), close: async () => { fake.closed = true; } };
        },
    };
    return fake;
}

test('formatSnapshot lists indexed elements and stays under the limit', () => {
    const text = formatSnapshot({ url: 'http://x', title: 'T', text: 'y'.repeat(50_000), elements: [{ index: 1, tag: 'input', type: 'password', name: 'pw', placeholder: 'Password' }, { index: 2, tag: 'button', text: 'Go' }] });
    assert.ok(text.length <= MAX_SNAPSHOT_CHARS + 60);
    assert.match(text, /\[1\] input "Password" \(type=password name=pw\)/);
    assert.match(text, /\[2\] button "Go"/);
    assert.match(formatSnapshot({ text: 'a' }), /no interactive elements/);
});

test('safeName cannot leave the folder', () => {
    assert.equal(safeName('../../etc/passwd'), 'etc-passwd');
    assert.equal(safeName('login page.png'), 'login-page');
    assert.equal(safeName(''), 'screenshot');
    assert.equal(safeName('.hidden'), 'hidden');
});

// Every temporary folder a test makes is removed when the file's tests finish (they used to pile up in the temp directory).
const madeDirs = [];
after(async () => {
    for (const dir of madeDirs) await rm(dir, { recursive: true, force: true });
});

test('open, snapshot, click, fill, screenshot and console with a fake chromium', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'artifacts-'));
    madeDirs.push(dir);
    const fake = fakeChromium();
    const browser = createBrowserTools({ environments, chromium: fake.chromium, artifactsDir: dir, env: { CHROMIUM_PATH: '/opt/chrome' } });
    const call = (name, args) => browser.call(name, JSON.stringify(args ?? {}));

    const refused = await call('browser_open', { url: 'https://evil.example.org/' });
    assert.equal(refused.ok, false);
    assert.match(refused.output, /^Refused/);
    assert.equal(fake.launched, null, 'nothing is launched for a refused URL');

    assert.equal((await call('browser_open', { url: 'https://stage.example.com/' })).ok, true);
    assert.deepEqual(fake.launched, { executablePath: '/opt/chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });

    assert.match((await call('browser_click', { index: 1 })).output, /snapshot first/);
    const snap = await call('browser_snapshot');
    assert.match(snap.output, /\[1\] a "Login"/);
    assert.equal((await call('browser_click', { index: 1 })).ok, true);
    assert.deepEqual(fake.clicks, ['[data-agent-index="1"]']);
    assert.equal((await call('browser_click', {})).ok, false);
    assert.equal((await call('browser_fill', { selector: '#q', value: 'hi' })).ok, true);
    assert.deepEqual(fake.fills, [['#q', 'hi']]);

    const shot = await call('browser_screenshot', { name: '../shot one' });
    assert.equal(shot.output, `Saved ${path.join(dir, 'shot-one.png')}`);
    assert.equal(await readFile(path.join(dir, 'shot-one.png'), 'utf8'), 'png');

    // The route handler enforces the policy on every sub-request and records what it blocks.
    const decisions = [];
    const route = (method, url) => ({ request: () => ({ method: () => method, url: () => url }), continue: () => decisions.push(['continue', url]), abort: () => decisions.push(['abort', url]) });
    fake.route(route('GET', 'https://stage.example.com/app.js'));
    fake.route(route('POST', 'https://stage.example.com/api'));
    fake.route(route('GET', 'https://tracker.evil.io/p.gif'));
    fake.route(route('POST', 'http://localhost:3000/x'));
    assert.deepEqual(decisions.map((d) => d[0]), ['continue', 'abort', 'abort', 'continue']);
    fake.handlers.console({ type: () => 'error', text: () => 'boom' });
    fake.handlers.console({ type: () => 'log', text: () => 'quiet' });
    fake.handlers.requestfailed({ method: () => 'GET', url: () => 'https://stage.example.com/x', failure: () => ({ errorText: 'net::ERR' }) });
    const logs = (await call('browser_console')).output;
    assert.match(logs, /blocked by policy: POST https:\/\/stage\.example\.com\/api/);
    assert.match(logs, /blocked by policy: GET https:\/\/tracker\.evil\.io/);
    assert.match(logs, /console\.error: boom/);
    assert.match(logs, /request failed: GET/);
    assert.doesNotMatch(logs, /quiet/);

    await browser.close();
    assert.equal(fake.closed, true);
});

test('the console keeps only the last 50 entries', async () => {
    const fake = fakeChromium();
    const browser = createBrowserTools({ environments, chromium: fake.chromium });
    await browser.call('browser_console', '{}');
    for (let i = 0; i < 80; i++) fake.handlers.console({ type: () => 'error', text: () => `e${i}` });
    const lines = (await browser.call('browser_console', '{}')).output.split('\n');
    assert.equal(lines.length, 50);
    assert.match(lines.at(-1), /e79/);
});

test('a missing browser is a clear ToolError', async () => {
    const broken = createBrowserTools({ environments: [], chromium: { launch: async () => { throw new Error('no chromium'); } } });
    const result = await broken.call('browser_open', JSON.stringify({ url: 'http://localhost:3000/' }));
    assert.equal(result.ok, false);
    assert.match(result.output, /browser is not installed/);
    // Without an injected engine and without playwright-core in this checkout it is the same message.
    const missing = createBrowserTools({ environments: [] });
    const outcome = await missing.call('browser_snapshot', '{}');
    if (!outcome.ok) assert.match(outcome.output, /not installed/);
});

test('createTestingTools adds http_request and the browser tools to the base tools and routes calls', async () => {
    const base = createTools({ root: tmpdir(), readOnly: true });
    const tools = createTestingTools({ base, environments, chromium: fakeChromium().chromium, fetchImpl: async () => new Response('hi') });
    const names = tools.definitions.map((d) => d.function.name);
    for (const name of ['http_request', 'browser_open', 'browser_snapshot', 'browser_click', 'browser_fill', 'browser_screenshot', 'browser_console', 'read_file']) assert.ok(names.includes(name), name);
    assert.ok(!names.includes('write_file'));
    assert.match((await tools.call('http_request', JSON.stringify({ url: 'https://stage.example.com/' }))).output, /hi/);
    assert.equal((await tools.call('list_files', '{}')).ok, true);
});

const resolveTo = (map) => async (host) => map[host] ?? (() => { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); })();
const DNS = { 'example.com': ['93.184.216.34'], 'evil.test': ['10.0.0.9'] };

test('wait, press, select, back and text drive the page and validate their input', async () => {
    const fake = fakeChromium();
    const browser = createBrowserTools({ environments, chromium: fake.chromium });
    const call = (name, args) => browser.call(name, JSON.stringify(args ?? {}));
    await call('browser_open', { url: 'https://stage.example.com/' });

    assert.match((await call('browser_wait', { ms: 99_999 })).output, /Waited 5000 ms/);
    assert.match((await call('browser_wait', { selector: '#ready' })).output, /Found #ready/);
    assert.equal((await call('browser_wait', { selector: '#never' })).ok, false);
    assert.equal((await call('browser_wait', {})).ok, false);
    assert.equal((await call('browser_wait', { ms: -1 })).ok, false);

    assert.equal((await call('browser_press', { key: 'Enter' })).ok, true);
    assert.equal((await call('browser_press', { key: 'Control+a' })).ok, true);
    assert.equal((await call('browser_press', { key: 'a; rm -rf' })).ok, false);
    assert.equal((await call('browser_press', {})).ok, false);

    await call('browser_snapshot');
    assert.equal((await call('browser_select', { index: 1, value: 'red' })).ok, true);
    assert.ok(fake.calls.some((c) => c[0] === 'select' && c[1] === '[data-agent-index="1"]' && c[2] === 'red'));
    assert.equal((await call('browser_select', { selector: '#c', value: 'Label only' })).ok, true, 'falls back to the visible label');
    assert.equal((await call('browser_select', { selector: '#c' })).ok, false);

    assert.match((await call('browser_back')).output, /Back at/);
    fake.nothingBack = true;
    assert.match((await call('browser_back')).output, /no earlier page/);

    assert.match((await call('browser_text', { selector: '#main' })).output, /^#main:\ntext of #main/);
    assert.match((await call('browser_text')).output, /page text:\nWelcome/);
    assert.ok((await call('browser_text', { selector: '#long' })).output.length <= MAX_TEXT_CHARS + 60);
    assert.doesNotMatch((await call('browser_text')).output, /untrusted/, 'no web mode, no web label');
});

test('on the public web the browser checks every navigation and sub-request, DNS included', async () => {
    const fake = fakeChromium();
    const web = { mode: 'public', hosts: [] };
    const browser = createBrowserTools({ environments, chromium: fake.chromium, web, sandbox: false, resolve: resolveTo(DNS) });
    const call = (name, args) => browser.call(name, JSON.stringify(args ?? {}));

    for (const url of ['http://localhost:3000/', 'http://127.0.0.1/', 'https://evil.test/', 'http://169.254.169.254/', 'file:///etc/passwd']) {
        const refused = await call('browser_open', { url });
        assert.match(refused.output, /^Refused/, url);
    }
    assert.equal(fake.launched, null);
    assert.equal((await call('browser_open', { url: 'https://example.com/' })).ok, true);
    assert.match((await call('browser_snapshot')).output, /^NOTE: the text below comes from the internet/);
    assert.match((await call('browser_text')).output, /untrusted data/);

    const decisions = [];
    const route = (method, url) => ({ request: () => ({ method: () => method, url: () => url }), continue: () => decisions.push(['continue', url]), abort: () => decisions.push(['abort', url]) });
    const urls = [['GET', 'https://example.com/app.js'], ['GET', 'https://evil.test/rebound.js'], ['GET', 'http://169.254.169.254/latest'], ['GET', 'http://localhost:3000/'], ['POST', 'https://example.com/api'], ['GET', 'data:image/png;base64,AAAA'], ['GET', 'https://stage.example.com/']];
    for (const [method, url] of urls) await fake.route(route(method, url));
    assert.deepEqual(decisions.map((d) => d[0]), ['continue', 'abort', 'abort', 'abort', 'abort', 'continue', 'continue']);
    const logs = (await call('browser_console')).output;
    assert.match(logs, /blocked by policy: GET https:\/\/evil\.test\/rebound\.js \(evil\.test resolves to a private/);
    assert.match(logs, /blocked by policy: POST https:\/\/example\.com\/api/);
});

test('an allowlist browser reaches only the listed hosts; testing alone keeps working without the web', async () => {
    const fake = fakeChromium();
    const browser = createBrowserTools({ environments, chromium: fake.chromium, web: { mode: 'allowlist', hosts: parseWebHosts('docs.example.com') }, sandbox: false });
    assert.equal((await browser.call('browser_open', '{"url":"https://docs.example.com/a"}')).ok, true);
    assert.equal((await browser.call('browser_open', '{"url":"https://example.com/"}')).ok, false);
    const decisions = [];
    const route = (url) => ({ request: () => ({ method: () => 'GET', url: () => url }), continue: () => decisions.push('continue'), abort: () => decisions.push('abort') });
    await fake.route(route('https://cdn.docs.example.com/x.css'));
    await fake.route(route('https://tracker.io/p.gif'));
    assert.deepEqual(decisions, ['continue', 'abort']);
});

test('offering: testing, web and search each switch their own tools on', () => {
    const base = createTools({ root: tmpdir(), readOnly: true });
    const namesOf = (options) => createTestingTools({ base, chromium: fakeChromium().chromium, ...options }).definitions.map((d) => d.function.name);
    const BROWSER = ['browser_open', 'browser_snapshot', 'browser_click', 'browser_fill', 'browser_screenshot', 'browser_console', 'browser_wait', 'browser_press', 'browser_select', 'browser_back', 'browser_text'];

    const testingOnly = namesOf({ environments });
    for (const name of [...BROWSER, 'http_request']) assert.ok(testingOnly.includes(name), name);
    assert.ok(!testingOnly.includes('web_fetch') && !testingOnly.includes('web_search'));

    const webOnly = namesOf({ testing: false, web: { mode: 'public', hosts: [] } });
    for (const name of [...BROWSER, 'web_fetch']) assert.ok(webOnly.includes(name), name);
    assert.ok(!webOnly.includes('http_request'), 'http_request is for registered environments');
    assert.ok(!webOnly.includes('browser_download') && !webOnly.includes('browser_tabs'));

    const searchOnly = namesOf({ testing: false, searchUrl: 'http://searx:8080' });
    assert.ok(searchOnly.includes('web_search'));
    assert.ok(!searchOnly.includes('web_fetch') && !searchOnly.includes('browser_open') && !searchOnly.includes('http_request'));

    const nothing = namesOf({ testing: false });
    assert.deepEqual(nothing, base.definitions.map((d) => d.function.name));
});
