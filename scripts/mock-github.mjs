// TEST-ONLY stand-in for the parts of GitHub the platform's auth flow talks to:
//   POST /app-manifests/:code/conversions   (GitHub App manifest flow)
//   GET  /login/oauth/authorize             (browser; ?as=<login> picks who "signs in")
//   POST /login/oauth/access_token          (code -> user token)
//   GET  /user                              (profile)
//   GET  /_log                              (what the platform sent, for assertions)
//   POST /_set                              (change installations/repositories, like a user would on github.com)
//   POST /graphql                           (Projects v2: a small fixed set of boards)
import { createServer } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';

// A real key so the platform can sign the App JWTs it sends to this mock.
const { privateKey: PEM } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const PEOPLE = [
    { id: 100, login: 'Owner', type: 'User' }, { id: 101, login: 'viewer1', type: 'User' }, { id: 102, login: 'mallory', type: 'User' },
    { id: 103, login: 'alice', type: 'User' }, { id: 200, login: 'atlas-helper', type: 'User' }, { id: 300, login: 'some-org', type: 'Organization' },
].map((p) => ({ ...p, avatar_url: `http://avatar/${p.login}` }));
let REPOS = ['owner/web', 'owner/api', 'owner/docs'];
let INSTALLATIONS = [{ id: 1, account: { login: 'Owner', type: 'User' }, repository_selection: 'all' }];
const ISSUE_LABELS = { 12: ['bug'], 9: ['docs', 'wip'], 21: ['frontend'] };
const PROJECTS = [{ id: 'PVT_roadmap', title: 'Roadmap', url: 'http://mock/projects/1' }, { id: 'PVT_frozen', title: 'Frozen', url: 'http://mock/projects/2' }];
const PROJECT_ITEMS = { 12: ['PVT_roadmap'], 9: ['PVT_frozen'] };
const comments = [];
let nextComment = 1000;
const labelObjects = (n) => (ISSUE_LABELS[n] ?? []).map((name) => ({ name }));
const labels = new Set();
let lastManifestName = 'agent-platform-test';

const IDS = { owner: 100, viewer1: 101, mallory: 102, alice: 103, 'atlas-helper': 200 };
const log = [];
const read = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => resolve(b)); });
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await read(req);
    if (req.method === 'POST' && /^\/app-manifests\/[^/]+\/conversions$/.test(url.pathname)) {
        log.push({ type: 'conversion' });
        return json(res, 201, {
            id: 4242, slug: lastManifestName.toLowerCase(), name: lastManifestName, html_url: `http://mock/apps/${lastManifestName.toLowerCase()}`,
            owner: { login: 'Owner' }, client_id: 'Iv1.mockclient', client_secret: 'mock-client-secret',
            pem: PEM, webhook_secret: 'mock-webhook-secret',
        });
    }
    // Manifest flow, like github.com: the browser POSTs the manifest form to /settings/apps/new[?state=...];
    // GitHub redirects to the manifest's redirect_url with a code and ONLY the state that was in that URL.
    if (req.method === 'POST' && /^\/(organizations\/[^/]+\/)?settings\/apps\/new$/.test(url.pathname)) {
        const manifest = JSON.parse(new URLSearchParams(body).get('manifest') ?? '{}');
        const target = new URL(manifest.redirect_url);
        target.searchParams.set('code', 'mockmanifestcode');
        const state = url.searchParams.get('state');
        if (state) target.searchParams.set('state', state);
        lastManifestName = manifest.name ?? lastManifestName;
        log.push({ type: 'manifest-post', hadState: Boolean(state), callback_urls: manifest.callback_urls, events: manifest.default_events });
        res.writeHead(302, { location: target.toString() });
        return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/login/oauth/authorize') {
        const redirect = new URL(url.searchParams.get('redirect_uri'));
        redirect.searchParams.set('code', `mockcode-${url.searchParams.get('as') ?? 'owner'}`);
        redirect.searchParams.set('state', url.searchParams.get('state'));
        res.writeHead(302, { location: redirect.toString() });
        return res.end();
    }
    if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
        const input = JSON.parse(body || '{}');
        log.push({ type: 'token-exchange', client_id: input.client_id, secret_ok: input.client_secret === 'mock-client-secret', redirect_uri: input.redirect_uri });
        if (input.client_id !== 'Iv1.mockclient' || input.client_secret !== 'mock-client-secret' || !String(input.code).startsWith('mockcode-')) {
            return json(res, 200, { error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' });
        }
        return json(res, 200, { access_token: `gho_${String(input.code).slice('mockcode-'.length)}` });
    }
    if (req.method === 'GET' && url.pathname === '/user') {
        const login = (req.headers.authorization ?? '').replace('Bearer gho_', '');
        if (!(login in IDS)) return json(res, 401, { message: 'Bad credentials' });
        return json(res, 200, { id: IDS[login], login: login === 'owner' ? 'Owner' : login, name: login, avatar_url: `http://avatar/${login}` });
    }
    // ---- the App API surface the bot features use ----
    let m;
    if (req.method === 'GET' && (m = /^\/apps\/([^/]+)$/.exec(url.pathname))) {
        return m[1] === 'taken-name' ? json(res, 200, { slug: m[1] }) : json(res, 404, { message: 'Not Found' });
    }
    if (req.method === 'GET' && url.pathname === '/app/installations') {
        return json(res, 200, INSTALLATIONS);
    }
    if (req.method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(url.pathname)) {
        return json(res, 201, { token: 'ghs_mocktoken000000000000000000000000', expires_at: new Date(Date.now() + 3600e3).toISOString() });
    }
    if (req.method === 'GET' && url.pathname === '/installation/repositories') {
        return json(res, 200, { total_count: REPOS.length, repositories: REPOS.map((full_name, i) => ({ id: i + 1, full_name, private: i === 1, default_branch: 'main', permissions: { push: true } })) });
    }
    if (req.method === 'GET' && (m = /^\/repos\/[^/]+\/[^/]+\/collaborators$/.exec(url.pathname))) return json(res, 200, PEOPLE.filter((p) => p.type === 'User' && p.login !== 'mallory'));
    if (req.method === 'GET' && (m = /^\/repos\/([^/]+)\/([^/]+)\/issues$/.exec(url.pathname))) {
        return json(res, 200, [
            { number: 12, title: 'Login button does nothing on Safari', html_url: `http://mock/${m[1]}/${m[2]}/issues/12`, user: { login: 'alice' }, updated_at: new Date().toISOString(), labels: labelObjects(12) },
            { number: 9, title: 'Docs: explain the retry policy', html_url: `http://mock/${m[1]}/${m[2]}/issues/9`, user: { login: 'viewer1' }, updated_at: new Date(Date.now() - 86400e3).toISOString(), labels: labelObjects(9) },
            { number: 7, title: 'a pull request listed as an issue', pull_request: {}, html_url: 'x', user: { login: 'alice' }, updated_at: new Date().toISOString() },
        ]);
    }
    if (req.method === 'GET' && (m = /^\/repos\/([^/]+)\/([^/]+)\/pulls$/.exec(url.pathname))) {
        return json(res, 200, [{ number: 21, title: 'Add dark mode toggle', html_url: `http://mock/${m[1]}/${m[2]}/pull/21`, user: { login: 'alice' }, updated_at: new Date().toISOString(), labels: labelObjects(21) }]);
    }
    if (req.method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/labels$/.test(url.pathname)) return json(res, 200, [...new Set([...Object.values(ISSUE_LABELS).flat(), 'good first issue'])].map((name) => ({ name })));
    if (req.method === 'GET' && (m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)$/.exec(url.pathname))) {
        return json(res, 200, { number: Number(m[3]), title: `Issue ${m[3]}`, body: '', labels: labelObjects(Number(m[3])) });
    }
    if (req.method === 'GET' && (m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/.exec(url.pathname))) {
        return json(res, 200, comments.filter((c) => c.repo === `${m[1]}/${m[2]}` && c.issue === Number(m[3])).map((c) => ({ id: c.id, body: c.body })));
    }
    if (req.method === 'POST' && (m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/.exec(url.pathname))) {
        const comment = { id: nextComment++, repo: `${m[1]}/${m[2]}`, issue: Number(m[3]), body: JSON.parse(body).body };
        comments.push(comment);
        log.push({ type: 'comment-created', repo: comment.repo, issue: comment.issue, id: comment.id, body: comment.body });
        return json(res, 201, { id: comment.id });
    }
    if (req.method === 'PATCH' && (m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/comments\/(\d+)$/.exec(url.pathname))) {
        const comment = comments.find((c) => c.id === Number(m[3]));
        if (!comment) return json(res, 404, { message: 'Not Found' });
        comment.body = JSON.parse(body).body;
        log.push({ type: 'comment-updated', repo: comment.repo, issue: comment.issue, id: comment.id, body: comment.body });
        return json(res, 200, { id: comment.id });
    }
    if (req.method === 'POST' && /\/reactions$/.test(url.pathname)) {
        log.push({ type: 'reaction', path: url.pathname, content: JSON.parse(body).content });
        return json(res, 201, {});
    }
    if (req.method === 'POST' && url.pathname === '/graphql') {
        const { query, variables } = JSON.parse(body || '{}');
        if (String(query).includes('projectsV2')) return json(res, 200, { data: { owner: { projectsV2: { nodes: PROJECTS } } } });
        if (String(query).includes('projectItems')) {
            const ids = PROJECT_ITEMS[variables.number] ?? [];
            return json(res, 200, { data: { repository: { item: { projectItems: { nodes: ids.map((id) => ({ project: { ...PROJECTS.find((p) => p.id === id), owner: { login: 'Owner' } } })) } } } } });
        }
        return json(res, 200, { data: {} });
    }
    if (req.method === 'POST' && url.pathname === '/_set') {
        const input = JSON.parse(body || '{}');
        if (input.repos) REPOS = input.repos;
        if (input.installations) INSTALLATIONS = input.installations;
        return json(res, 200, { repos: REPOS });
    }
    if (req.method === 'POST' && (m = /^\/repos\/([^/]+)\/([^/]+)\/labels$/.exec(url.pathname))) {
        const key = `${m[1]}/${m[2]}:${JSON.parse(body || '{}').name}`;
        log.push({ type: 'label', key });
        if (labels.has(key)) return json(res, 422, { message: 'already_exists' });
        labels.add(key);
        return json(res, 201, {});
    }
    if (req.method === 'GET' && (m = /^\/user\/(\d+)$/.exec(url.pathname))) {
        const person = PEOPLE.find((p) => p.id === Number(m[1]));
        return person ? json(res, 200, person) : json(res, 404, { message: 'Not Found' });
    }
    if (req.method === 'GET' && (m = /^\/users\/([^/]+)$/.exec(url.pathname))) {
        const person = PEOPLE.find((p) => p.login.toLowerCase() === m[1].toLowerCase());
        return person ? json(res, 200, person) : json(res, 404, { message: 'Not Found' });
    }
    if (url.pathname === '/_log') return json(res, 200, log);
    json(res, 404, { message: 'not found' });
}).listen(4000, '0.0.0.0', () => console.log('mock github on :4000'));
