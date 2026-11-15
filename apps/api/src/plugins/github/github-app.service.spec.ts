import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret } from '@/core/crypto/encryption';
import { GitHubAppService } from './github-app.service';
import { assessApp, isPublicUrl } from './manifest';

const github = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@octokit/app', () => ({ App: class { octokit = { request: github.request }; } }));

function service(env: Record<string, string>) {
    const config = { WEB_URL: 'http://localhost:3000', API_PORT: 3005, GITHUB_WEB_URL: 'https://github.com', GITHUB_API_BASE: 'https://api.github.com', PUBLIC_API_URL: '', AUTH_BASE_URL: '', ...env };
    const apps = {
        findCurrent: vi.fn().mockResolvedValue(null),
        upsertBySlug: vi.fn(async (values: Record<string, unknown>) => ({ id: 'row-1', ...values })),
        setPrivateKey: vi.fn(async (id: string, privateKeyEnc: string) => ({ id, slug: 'atlas', appId: '123', privateKeyEnc })),
        setAccess: vi.fn(async (id: string, permissions: Record<string, string> | null, events: string[] | null) => ({ id, slug: 'atlas', appId: '123', permissions, events, features: [] })),
    };
    const svc = new GitHubAppService({ get: (key: string) => (config as Record<string, unknown>)[key] } as never, apps as never, {} as never, {} as never);
    return { svc, apps };
}

describe('GitHub App manifest URLs', () => {
    it('sends the webhook to the public (tunnel) URL but browser redirects to the stable auth URL', () => {
        const { svc } = service({ PUBLIC_API_URL: 'https://abc.trycloudflare.com/', AUTH_BASE_URL: 'http://localhost:3005' });
        const { manifest } = svc.buildManifestSetup();
        expect(manifest.hook_attributes).toEqual({ url: 'https://abc.trycloudflare.com/webhooks/github', active: true });
        expect(manifest.default_events).toContain('issue_comment');
        expect(manifest.redirect_url).toBe('http://localhost:3005/plugins/github/manifest/callback');
        expect(manifest.setup_url).toBe('http://localhost:3005/plugins/github/installed');
        expect(manifest.setup_on_update).toBe(true);
        expect(manifest.callback_urls).toEqual(['http://localhost:3005/auth/callback', 'http://localhost:3005/auth/github/callback', 'http://localhost:3005/plugins/github/speaker/callback']);
        expect(manifest.request_oauth_on_install).toBe(false);
        expect(manifest.url).toBe('http://localhost:3000'); // homepage stays the dashboard
    });

    it('creates the App under an organization and requests optional capability packs', () => {
        const { svc } = service({ PUBLIC_API_URL: 'https://bot.example.com' });
        const setup = svc.buildManifestSetup('acme', 'atlas', ['actions', 'security']);
        expect(setup.action).toContain('/organizations/acme/settings/apps/new');
        expect(setup.manifest.default_permissions).toMatchObject({ actions: 'read', security_events: 'read', issues: 'write' });
        expect(setup.manifest.default_events).toEqual(expect.arrayContaining(['workflow_run', 'code_scanning_alert', 'issues']));
        expect(svc.takeState(setup.state)).toEqual({ owner: 'acme', features: ['actions', 'security'] });
        expect(svc.takeState(setup.state)).toBeNull();
    });

    it('puts the issued state into the action URL the browser posts to', () => {
        const { svc } = service({});
        const { action, state } = svc.buildManifestSetup();
        expect(new URL(action).searchParams.get('state')).toBe(state);
        expect(svc.consumeState(state)).toBe(true);
        expect(svc.consumeState(state)).toBe(false); // one-shot
    });

    it('browser redirects fall back to the local API port, and no webhook is declared without a public URL (GitHub rejects localhost)', () => {
        const { manifest } = service({}).svc.buildManifestSetup();
        expect(manifest.redirect_url).toBe('http://localhost:3005/plugins/github/manifest/callback');
        expect(manifest).not.toHaveProperty('hook_attributes');
        expect(manifest.default_events).toContain('issue_comment');
        expect(service({ PUBLIC_API_URL: 'http://192.168.1.20:3005' }).svc.buildManifestSetup().manifest).not.toHaveProperty('hook_attributes');
    });

    it('explains why GitHub cannot deliver events when the address is not public', () => {
        expect(service({}).svc.webhookWarning()).toContain('PUBLIC_API_URL');
        expect(service({ PUBLIC_API_URL: 'https://bot.example.com' }).svc.webhookWarning()).toBeNull();
    });

    it('only offers webhook URL sync for an https public URL', () => {
        expect(service({}).svc.canSyncWebhookUrl()).toBe(false);
        expect(service({ PUBLIC_API_URL: 'http://tunnel.local' }).svc.canSyncWebhookUrl()).toBe(false);
        expect(service({ PUBLIC_API_URL: 'https://abc.trycloudflare.com' }).svc.canSyncWebhookUrl()).toBe(true);
    });

    it('requests read access to organization projects only when asked', () => {
        const { svc } = service({});
        expect(svc.buildManifestSetup(undefined, 'atlas').manifest.default_permissions).not.toHaveProperty('organization_projects');
        expect(svc.buildManifestSetup(undefined, 'atlas', ['projects']).manifest.default_permissions).toMatchObject({ organization_projects: 'read', issues: 'write' });
    });
});

describe('isPublicUrl', () => {
    it('accepts public hosts and refuses everything GitHub cannot reach', () => {
        for (const url of ['https://bot.example.com/x', 'http://203.0.113.9:3005', 'https://abc.trycloudflare.com']) expect(isPublicUrl(url)).toBe(true);
        for (const url of ['http://localhost:3005', 'http://127.0.0.1:3005', 'http://10.1.2.3', 'http://172.20.0.5', 'http://192.168.0.2', 'http://169.254.1.1', 'http://[::1]:3005', 'http://api:3005', 'http://nas.local', 'ftp://example.com', 'not a url']) {
            expect(isPublicUrl(url), url).toBe(false);
        }
        expect(isPublicUrl('http://172.32.0.1')).toBe(true);
    });
});

describe('assessApp', () => {
    const good = { permissions: { metadata: 'read', contents: 'write', issues: 'write', pull_requests: 'write', checks: 'write' }, events: ['issues', 'issue_comment', 'pull_request', 'pull_request_review', 'pull_request_review_comment'] };
    it('has nothing to say about a well configured App', () => expect(assessApp(good)).toEqual([]));
    it('reports missing or too weak permissions and missing events', () => {
        const out = assessApp({ permissions: { metadata: 'read', contents: 'read', issues: 'write' }, events: ['issues'] });
        expect(out.join('\n')).toContain('“contents” permission set to write (it is read)');
        expect(out.join('\n')).toContain('“pull_requests” permission set to write (it has none)');
        expect(out.join('\n')).toContain('issue_comment');
        expect(assessApp({ permissions: { ...good.permissions, contents: 'admin' }, events: good.events })).toEqual([]);
    });
});

describe('connecting an existing GitHub App', () => {
    const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----';
    const input = { appId: '123', privateKey: key, webhookSecret: 'whsec', clientId: 'Iv1.abc', clientSecret: 'cs' };
    const appData = { id: 123, slug: 'atlas', name: 'Atlas', owner: { login: 'acme' }, html_url: 'https://github.com/apps/atlas', permissions: { metadata: 'read', contents: 'write', issues: 'write', pull_requests: 'write', checks: 'write' }, events: ['issues', 'issue_comment', 'pull_request', 'pull_request_review', 'pull_request_review_comment'] };

    it('verifies the credentials with GitHub, stores them encrypted and points the webhook at this server', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData }).mockResolvedValueOnce({ data: {} });
        const { svc, apps } = service({ PUBLIC_API_URL: 'https://bot.example.com' });
        const { app, warnings } = await svc.connectExisting(input);
        expect(github.request).toHaveBeenNthCalledWith(1, 'GET /app');
        expect(github.request).toHaveBeenNthCalledWith(2, 'PATCH /app/hook/config', { data: { url: 'https://bot.example.com/webhooks/github', content_type: 'json', secret: 'whsec' } });
        expect(warnings).toEqual([]);
        expect(app.slug).toBe('atlas');
        const stored = apps.upsertBySlug.mock.calls[0][0] as Record<string, unknown>;
        expect(stored).toMatchObject({ appId: '123', clientId: 'Iv1.abc', ownerLogin: 'acme' });
        expect(String(stored.privateKeyEnc)).not.toContain('BEGIN');
        expect(String(stored.webhookSecretEnc)).not.toContain('whsec');
    });

    it('accepts a key pasted with literal \\n sequences', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData });
        const { svc } = service({});
        await expect(svc.connectExisting({ ...input, privateKey: key.replace(/\n/g, '\\n') })).resolves.toBeDefined();
    });

    it('warns instead of failing when the server is not public, the App is under-configured or has no OAuth credentials', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: { ...appData, permissions: { metadata: 'read' }, events: [] } });
        const { svc } = service({});
        const { warnings } = await svc.connectExisting({ ...input, clientId: undefined, clientSecret: undefined });
        const text = warnings.join('\n');
        expect(text).toContain('“issues” permission');
        expect(text).toContain('not subscribed');
        expect(text).toContain('PUBLIC_API_URL');
        expect(text).toContain('Sign in with GitHub');
    });

    it('refuses bad input before talking to GitHub or storing anything', async () => {
        github.request.mockReset();
        const { svc, apps } = service({});
        await expect(svc.connectExisting({ ...input, appId: 'abc' })).rejects.toThrow('App ID');
        await expect(svc.connectExisting({ ...input, privateKey: 'hello' })).rejects.toThrow('.pem');
        await expect(svc.connectExisting({ ...input, clientSecret: '' })).rejects.toThrow('both the client id and the client secret');
        expect(github.request).not.toHaveBeenCalled();
        expect(apps.upsertBySlug).not.toHaveBeenCalled();
    });

    it('refuses credentials GitHub rejects and an App that is not the one named', async () => {
        const { svc, apps } = service({});
        github.request.mockReset().mockRejectedValueOnce(Object.assign(new Error('Bad credentials'), { status: 401 }));
        await expect(svc.connectExisting(input)).rejects.toThrow('rejected this App ID and private key');
        github.request.mockReset().mockResolvedValueOnce({ data: { ...appData, id: 999 } });
        await expect(svc.connectExisting(input)).rejects.toThrow('different App');
        expect(apps.upsertBySlug).not.toHaveBeenCalled();
    });

    it('reports a webhook it could not update without failing the connection', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData }).mockRejectedValueOnce(new Error('nope'));
        const { warnings } = await service({ PUBLIC_API_URL: 'https://bot.example.com' }).svc.connectExisting(input);
        expect(warnings.join('\n')).toContain('Could not point the App\'s webhook');
    });
});

describe('connecting an existing GitHub App without knowing its webhook secret', () => {
    const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----';
    const base = { appId: '123', privateKey: key, clientId: 'Iv1.abc', clientSecret: 'cs' };
    const appData = { id: 123, slug: 'atlas', name: 'Atlas', owner: { login: 'acme' }, html_url: 'https://github.com/apps/atlas', permissions: { metadata: 'read', contents: 'write', issues: 'write', pull_requests: 'write', checks: 'write' }, events: ['issues', 'issue_comment', 'pull_request', 'pull_request_review', 'pull_request_review_comment'] };

    it('creates a secret, stores it encrypted and sets that same secret on the App', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData }).mockResolvedValueOnce({ data: {} });
        const { svc, apps } = service({});
        const { warnings } = await svc.connectExisting(base);
        const [route, options] = github.request.mock.calls[1] as [string, { data: Record<string, string> }];
        const sent = options.data;
        expect(route).toBe('PATCH /app/hook/config');
        expect(sent.secret).toMatch(/^[0-9a-f]{64}$/);
        expect(sent.url).toBeUndefined(); // not public: the URL is left alone
        // What was stored is exactly what GitHub was told, and it is not stored in clear.
        const stored = apps.upsertBySlug.mock.calls[0][0] as { webhookSecretEnc: string };
        expect(stored.webhookSecretEnc).not.toContain(sent.secret);
        expect(decryptSecret(stored.webhookSecretEnc)).toBe(sent.secret);
        expect(warnings.join('\n')).not.toContain(sent.secret);
    });

    it('two connections never share a secret', async () => {
        github.request.mockReset().mockResolvedValue({ data: appData });
        const { svc } = service({});
        await svc.connectExisting(base);
        await svc.connectExisting(base);
        const secrets = github.request.mock.calls.filter((call) => call[0] === 'PATCH /app/hook/config').map((call) => (call[1] as { data: { secret: string } }).data.secret);
        expect(new Set(secrets).size).toBe(2);
    });

    it('with a public address it also points the webhook at this server', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData }).mockResolvedValueOnce({ data: {} });
        const { svc } = service({ PUBLIC_API_URL: 'https://bot.example.com' });
        await svc.connectExisting(base);
        // In `data`: a bare `url` option would replace the request address.
        expect(github.request.mock.calls[1][1]).toMatchObject({ data: { url: 'https://bot.example.com/webhooks/github', content_type: 'json' } });
        expect(github.request.mock.calls[1][1]).not.toHaveProperty('url');
    });

    it('when GitHub refuses the secret (an App with no webhook) the connection still works and the secret is shown ONCE so it can be set by hand', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData }).mockRejectedValueOnce(new Error('Not Found'));
        const { svc, apps } = service({});
        const { warnings } = await svc.connectExisting(base);
        const stored = decryptSecret((apps.upsertBySlug.mock.calls[0][0] as { webhookSecretEnc: string }).webhookSecretEnc);
        expect(warnings.join('\n')).toContain('Could not set a webhook secret');
        expect(warnings.join('\n')).toContain(stored);
    });

    it('a secret the operator supplies is kept and, without a public address, not pushed', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData });
        const { svc, apps } = service({});
        await svc.connectExisting({ ...base, webhookSecret: 'my-own-existing-secret' });
        expect(github.request).toHaveBeenCalledTimes(1);
        expect(decryptSecret((apps.upsertBySlug.mock.calls[0][0] as { webhookSecretEnc: string }).webhookSecretEnc)).toBe('my-own-existing-secret');
    });
});

describe('replacing the private key of the connected App', () => {
    const key = '-----BEGIN RSA PRIVATE KEY-----\nNEWKEY\n-----END RSA PRIVATE KEY-----';
    const appData = { id: 123, slug: 'atlas', permissions: { metadata: 'read', contents: 'write', issues: 'write', pull_requests: 'write', checks: 'write' }, events: ['issues', 'issue_comment', 'pull_request', 'pull_request_review', 'pull_request_review_comment'] };
    const connected = { id: 'row-1', appId: '123', slug: 'atlas' };

    it('proves the new key for THIS App, then swaps only the key (stored encrypted)', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: appData });
        const { svc, apps } = service({});
        apps.findCurrent.mockResolvedValue(connected);
        const { warnings } = await svc.replacePrivateKey(key);
        expect(github.request).toHaveBeenCalledWith('GET /app');
        expect(warnings).toEqual([]);
        const [id, enc] = apps.setPrivateKey.mock.calls[0];
        expect(id).toBe('row-1');
        expect(enc).not.toContain('NEWKEY');
        expect(decryptSecret(enc)).toBe(key);
        expect(apps.upsertBySlug).not.toHaveBeenCalled(); // nothing else about the App changed
    });

    it('a key that belongs to another App, or that GitHub rejects, changes nothing', async () => {
        const { svc, apps } = service({});
        apps.findCurrent.mockResolvedValue(connected);
        github.request.mockReset().mockResolvedValueOnce({ data: { ...appData, id: 999 } });
        await expect(svc.replacePrivateKey(key)).rejects.toThrow('different App');
        github.request.mockReset().mockRejectedValueOnce(Object.assign(new Error('Bad credentials'), { status: 401 }));
        await expect(svc.replacePrivateKey(key)).rejects.toThrow('rejected this App ID and private key');
        expect(apps.setPrivateKey).not.toHaveBeenCalled();
    });

    it('refuses a file that is not a key before talking to GitHub, and needs a connected App', async () => {
        github.request.mockReset();
        const { svc, apps } = service({});
        apps.findCurrent.mockResolvedValue(connected);
        await expect(svc.replacePrivateKey('hello')).rejects.toThrow('.pem');
        expect(github.request).not.toHaveBeenCalled();
        apps.findCurrent.mockResolvedValue(null);
        await expect(svc.replacePrivateKey(key)).rejects.toThrow('No GitHub App registered');
    });

    it('reports what is still wrong with the App while it is at it', async () => {
        github.request.mockReset().mockResolvedValueOnce({ data: { ...appData, permissions: { metadata: 'read' }, events: [] } });
        const { svc, apps } = service({});
        apps.findCurrent.mockResolvedValue(connected);
        const { warnings } = await svc.replacePrivateKey(key);
        expect(warnings.join('\n')).toContain('“issues” permission');
    });
});

describe('looking an App up from a name or a link', () => {
    afterEach(() => vi.unstubAllGlobals());
    const reply = (status: number, body: unknown = {}) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));

    it('a public App: its id, owner and the page where its key is generated', async () => {
        reply(200, { id: 4242, name: 'Atlas', owner: { login: 'acme', type: 'Organization' } });
        const found = await service({}).svc.lookupApp('https://github.com/apps/atlas');
        expect(found).toEqual({ found: true, slug: 'atlas', appId: '4242', name: 'Atlas', ownerLogin: 'acme', settingsUrl: 'https://github.com/organizations/acme/settings/apps/atlas' });
        expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('https://api.github.com/apps/atlas');
    });

    it('a personal App links to the personal settings page', async () => {
        reply(200, { id: 7, name: 'Mine', owner: { login: 'alice', type: 'User' } });
        expect((await service({}).svc.lookupApp('mine')).settingsUrl).toBe('https://github.com/settings/apps/mine');
    });

    it('a private App is invisible to lookups: that is an answer with a link, not a failure', async () => {
        reply(404);
        const found = await service({}).svc.lookupApp('atlas');
        expect(found).toEqual({ found: false, slug: 'atlas', settingsUrl: 'https://github.com/settings/apps/atlas' });
    });

    it('rejects things that are not an App reference, and reports GitHub trouble plainly', async () => {
        await expect(service({}).svc.lookupApp('not a name!!')).rejects.toThrow('name');
        reply(500);
        await expect(service({}).svc.lookupApp('atlas')).rejects.toThrow('answered 500');
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
        await expect(service({}).svc.lookupApp('atlas')).rejects.toThrow('Could not reach GitHub');
    });
});
