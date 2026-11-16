import { describe, expect, it, vi } from 'vitest';
import { WebhookAuthError, WebhookFormatError, definePlatform, type PluginContext } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { botFrom, deliveryAuthentic, JiraPlatformPlugin, signature, slugOf } from './jira.plugin';

const SECRET = 'a-very-long-random-secret';
const creds = { siteUrl: 'https://acme.atlassian.net', email: 'bot@acme.com', apiToken: 'tok', webhookSecret: SECRET };

/** A tiny in-memory Jira Cloud. Routes are matched by "METHOD /path"; every call is recorded. */
function fakeJira(overrides: Record<string, (url: URL, body: any) => unknown> = {}) {
    const calls: Array<{ method: string; path: string; body: any; auth: string | null }> = [];
    const comments = new Map<string, Array<{ id: string; body: unknown }>>();
    let nextComment = 100;
    const routes: Record<string, (url: URL, body: any) => unknown> = {
        'GET /rest/api/3/myself': () => ({ accountId: 'acc-bot', displayName: 'Atlas Bot', active: true, avatarUrls: { '48x48': 'https://img/atlas.png' } }),
        'GET /rest/api/3/mypermissions': () => ({ permissions: { BROWSE_PROJECTS: { havePermission: true }, ADD_COMMENTS: { havePermission: true }, CREATE_ISSUES: { havePermission: true } } }),
        'GET /rest/api/3/project/search': () => ({ values: [{ id: '1', key: 'PROJ', name: 'Platform' }, { id: '2', key: 'OPS', name: 'Operations' }], isLast: true }),
        'POST /rest/api/3/search/jql': () => ({ issues: [{ key: 'PROJ-12', fields: { summary: 'Login is slow', labels: ['backend'], reporter: { displayName: 'Alice' }, updated: '2026-10-18T10:00:00.000+0000', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'It takes ages' }] }] } } }] }),
        'GET /rest/api/3/label': () => ({ values: ['backend', 'urgent'] }),
        'GET /rest/api/3/users/search': () => [{ accountId: 'u1', displayName: 'Alice', accountType: 'atlassian', active: true }, { accountId: 'u2', displayName: 'Some App', accountType: 'app', active: true }, { accountId: 'u3', displayName: 'Gone', accountType: 'atlassian', active: false }],
        ...overrides,
    };
    const fetchImpl = vi.fn(async (input: URL | string, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? null;
        calls.push({ method, path: url.pathname, body, auth });
        const issueComment = /^\/rest\/api\/3\/issue\/([^/]+)\/comment(?:\/(\d+))?$/.exec(url.pathname);
        if (issueComment) {
            const [, key, id] = issueComment;
            const list = comments.get(key) ?? [];
            if (method === 'GET') return json({ comments: list, total: list.length });
            if (method === 'POST') {
                const created = { id: String(nextComment++), body: body.body };
                comments.set(key, [created, ...list]);
                return json(created, 201);
            }
            if (method === 'PUT') {
                const found = list.find((comment) => comment.id === id);
                if (!found) return new Response('{}', { status: 404 });
                found.body = body.body;
                return json(found);
            }
        }
        const route = routes[`${method} ${url.pathname}`];
        if (!route) return new Response(JSON.stringify({ errorMessages: [`no route ${method} ${url.pathname}`] }), { status: 404 });
        const result = route(url, body);
        return result instanceof Response ? result : json(result);
    });
    return { fetchImpl, calls, comments };
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

function setup(jira = fakeJira(), stored: unknown = creds, urls: Partial<PluginContext['urls']> = {}) {
    const kv = new Map<string, unknown>();
    if (stored) kv.set('credentials', stored);
    const store = {
        get: async (key: string) => (kv.has(key) ? kv.get(key) : null),
        set: vi.fn(async (key: string, value: unknown) => void kv.set(key, value)),
        delete: async (key: string) => void kv.delete(key),
    };
    const ctx = {
        pluginId: 'jira',
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        config: {},
        secret: () => undefined,
        store,
        urls: { api: 'http://localhost:3005', web: 'http://localhost:3000', publicApi: 'https://bot.example.com', ...urls },
        fetch: jira.fetchImpl,
        notify: vi.fn(),
    } as unknown as PluginContext;
    const registry = { context: async () => ctx, register: vi.fn() };
    const plugin = new JiraPlatformPlugin(registry as never);
    return { plugin, ctx, kv, store, jira, registry };
}

describe('Jira bot identity', () => {
    it('the handle and labels come from the account name', () => {
        expect(slugOf('Atlas Bot')).toBe('atlas-bot');
        expect(slugOf('  Ünï—Bot!! ')).toBe('n-bot');
        expect(slugOf('A')).toBe('jira-bot');
        const bot = botFrom({ accountId: 'acc-1', displayName: 'Atlas Bot', avatarUrls: { '48x48': 'u' } });
        expect(bot).toMatchObject({ handle: '@atlas-bot', mentionHandles: ['@atlas-bot'], triggerLabel: 'atlas-bot', triageLabel: 'atlas-bot-review', botLogin: 'acc-1', assignee: { login: 'Atlas Bot', id: 'acc-1' }, speaksAs: 'app' });
    });
});

describe('Jira webhook authenticity', () => {
    const body = '{"webhookEvent":"comment_created"}';
    it('accepts a valid X-Hub-Signature HMAC or the shared token in the URL, and nothing else', () => {
        expect(deliveryAuthentic(SECRET, { headers: { 'x-hub-signature': signature(SECRET, body) }, rawBody: body })).toBe(true);
        expect(deliveryAuthentic(SECRET, { headers: {}, rawBody: body, query: { token: SECRET } })).toBe(true);
        expect(deliveryAuthentic(SECRET, { headers: { 'x-hub-signature': signature('other', body) }, rawBody: body })).toBe(false);
        expect(deliveryAuthentic(SECRET, { headers: { 'x-hub-signature': signature(SECRET, 'tampered') }, rawBody: body })).toBe(false);
        expect(deliveryAuthentic(SECRET, { headers: {}, rawBody: body, query: { token: 'nope' } })).toBe(false);
        expect(deliveryAuthentic(SECRET, { headers: {}, rawBody: body })).toBe(false);
    });
    it('with no secret stored nothing is ever authentic', () => {
        expect(deliveryAuthentic('', { headers: {}, rawBody: body, query: { token: '' } })).toBe(false);
    });
});

describe('Jira plugin shape', () => {
    it('is a work-source-only platform that passes the SDK and registry checks', () => {
        const { plugin } = setup();
        expect(definePlatform(plugin)).toBe(plugin);
        expect(plugin.manifest.provides).toEqual(['work-source']);
        expect((plugin as { codeHost?: unknown }).codeHost).toBeUndefined();
        const real = new PluginRegistry({ get: () => undefined } as never, {} as never, {} as never);
        expect(() => real.register(plugin, 'builtin')).not.toThrow();
    });
});

describe('connecting a Jira bot', () => {
    const values = { siteUrl: 'https://acme.atlassian.net/', email: ' bot@acme.com ', apiToken: ' tok ', webhookSecret: SECRET };

    it('proves the account with Jira, then stores the credentials encrypted and returns the bot', async () => {
        const { plugin, ctx, store, jira } = setup(fakeJira(), null);
        const result = await plugin.connect.submit(ctx, values);
        expect(result.bot).toMatchObject({ name: 'Atlas Bot', handle: '@atlas-bot' });
        expect(result.warnings).toEqual([]);
        expect(store.set).toHaveBeenCalledWith('credentials', { siteUrl: 'https://acme.atlassian.net', email: 'bot@acme.com', apiToken: 'tok', webhookSecret: SECRET }, { encrypt: true });
        // Basic auth with the trimmed e-mail and token.
        expect(jira.calls[0].auth).toBe(`Basic ${Buffer.from('bot@acme.com:tok').toString('base64')}`);
        expect(ctx.notify).toHaveBeenCalledWith('bot');
    });

    it('stores nothing when Jira rejects the credentials, and says so plainly', async () => {
        const { plugin, ctx, store } = setup(fakeJira({ 'GET /rest/api/3/myself': () => new Response('{}', { status: 401 }) }), null);
        await expect(plugin.connect.submit(ctx, values)).rejects.toThrow('Jira rejected the e-mail and API token');
        expect(store.set).not.toHaveBeenCalled();
    });

    it('refuses bad input before any call: insecure site, short secret, missing token, deactivated account', async () => {
        const { plugin, ctx, store, jira } = setup(fakeJira(), null);
        await expect(plugin.connect.submit(ctx, { ...values, siteUrl: 'http://acme.atlassian.net' })).rejects.toThrow('https://');
        await expect(plugin.connect.submit(ctx, { ...values, siteUrl: 'nonsense' })).rejects.toThrow('not a valid URL');
        await expect(plugin.connect.submit(ctx, { ...values, webhookSecret: 'short' })).rejects.toThrow('at least 12 characters');
        await expect(plugin.connect.submit(ctx, { ...values, apiToken: ' ' })).rejects.toThrow('e-mail and API token are required');
        expect(jira.fetchImpl).not.toHaveBeenCalled();
        const off = setup(fakeJira({ 'GET /rest/api/3/myself': () => ({ accountId: 'x', displayName: 'Old', active: false }) }), null);
        await expect(off.plugin.connect.submit(off.ctx, values)).rejects.toThrow('deactivated');
        expect(store.set).not.toHaveBeenCalled();
        expect(off.store.set).not.toHaveBeenCalled();
    });

    it('warns about missing permissions and an unreachable server, but still connects', async () => {
        const jira = fakeJira({ 'GET /rest/api/3/mypermissions': () => ({ permissions: { BROWSE_PROJECTS: { havePermission: true }, ADD_COMMENTS: { havePermission: false }, CREATE_ISSUES: { havePermission: false } } }) });
        const { plugin, ctx } = setup(jira, null, { publicApi: 'http://localhost:3005' });
        const { warnings } = await plugin.connect.submit(ctx, values);
        expect(warnings.join('\n')).toContain('cannot add comments');
        expect(warnings.join('\n')).toContain('cannot create issues');
        expect(warnings.join('\n')).toContain('PUBLIC_API_URL');
    });

    it('its connect form is a short path: every step names real fields, no field is in two steps, and the required ones are not hidden as optional', () => {
        const connect = setup().plugin.connect!;
        const keys = new Set(connect.fields.map((field) => field.key));
        const grouped = (connect.groups ?? []).flatMap((group) => group.keys);
        expect(grouped.every((key) => keys.has(key))).toBe(true);
        expect(new Set(grouped).size).toBe(grouped.length);
        for (const group of connect.groups ?? []) {
            expect(group.title.length).toBeGreaterThan(0);
            if (group.optional) expect(group.keys.some((key) => connect.fields.find((field) => field.key === key && 'required' in field && field.required))).toBe(false);
        }
        // Every required field is reachable in a step that is open by default.
        const open = (connect.groups ?? []).filter((group) => !group.optional).flatMap((group) => group.keys);
        for (const field of connect.fields) if ('required' in field && field.required) expect(open).toContain(field.key);
    });

    it('tells the operator how to register the webhook with this server\'s address', async () => {
        const { plugin, ctx } = setup();
        const steps = (await plugin.connect.instructions(ctx)).join('\n');
        expect(steps).toContain('https://bot.example.com/webhooks/jira?token=');
        expect(steps).toContain('Comment created');
    });
});

describe('replacing the Jira bot credentials', () => {
    it('proves the new token with Jira before storing it, and keeps the webhook secret unless one is given', async () => {
        const { plugin, ctx, store } = setup();
        const result = await plugin.rotate!.submit(ctx, { apiToken: ' new-token ' });
        expect(result.bot).toMatchObject({ name: 'Atlas Bot' });
        expect(result.warnings).toEqual([]);
        expect(store.set).toHaveBeenCalledWith('credentials', { siteUrl: 'https://acme.atlassian.net', email: 'bot@acme.com', apiToken: 'new-token', webhookSecret: SECRET }, { encrypt: true });
        expect(ctx.notify).toHaveBeenCalledWith('bot');
    });

    it('does not store a token Jira refuses, so the working one stays', async () => {
        const { plugin, ctx, store } = setup(fakeJira({ 'GET /rest/api/3/myself': () => new Response('{}', { status: 401 }) }));
        await expect(plugin.rotate!.submit(ctx, { apiToken: 'bad' })).rejects.toThrow('Jira rejected the e-mail and API token');
        expect(store.set).not.toHaveBeenCalled();
    });

    it('refuses an empty token or a too-short new secret, and says how to update the webhook when the secret changes', async () => {
        const { plugin, ctx } = setup();
        await expect(plugin.rotate!.submit(ctx, { apiToken: ' ' })).rejects.toThrow('new API token is required');
        await expect(plugin.rotate!.submit(ctx, { apiToken: 'tok2', webhookSecret: 'short' })).rejects.toThrow('at least 12 characters');
        const { warnings } = await plugin.rotate!.submit(ctx, { apiToken: 'tok2', webhookSecret: 'another-long-secret' });
        expect(warnings.join('\n')).toContain('webhook secret changed');
    });

    it('cannot be used before Jira is connected, and points at where the token is created', async () => {
        const off = setup(fakeJira(), null);
        await expect(off.plugin.rotate!.submit(off.ctx, { apiToken: 'x' })).rejects.toThrow('not connected yet');
        const links = await setup().plugin.rotate!.links(setup().ctx);
        expect(links[0].url).toContain('id.atlassian.com');
    });
});

describe('Jira status and directory', () => {
    it('before connecting: not configured, no bot', async () => {
        const { plugin, ctx } = setup(fakeJira(), null);
        expect(await plugin.status(ctx)).toMatchObject({ configured: false, bot: null, scopes: [] });
        expect(await plugin.getBot(ctx)).toBeNull();
        expect(await plugin.sync(ctx)).toEqual({ installations: 0, repositories: 0 });
    });

    it('connected: the bot, the site and the projects as work scopes', async () => {
        const { plugin, ctx } = setup();
        const status = await plugin.status(ctx);
        expect(status).toMatchObject({ configured: true, installed: true, appUrl: 'https://acme.atlassian.net', bot: { name: 'Atlas Bot' } });
        expect(status.scopes).toEqual([
            { id: 'PROJ', label: 'Platform (PROJ)', kind: 'project', url: 'https://acme.atlassian.net/browse/PROJ' },
            { id: 'OPS', label: 'Operations (OPS)', kind: 'project', url: 'https://acme.atlassian.net/browse/OPS' },
        ]);
        expect(status.warnings).toEqual([]);
        expect(await plugin.sync(ctx)).toEqual({ installations: 1, repositories: 2 });
    });

    it('warns when Jira cannot reach the server or cannot list projects', async () => {
        const { plugin, ctx } = setup(fakeJira({ 'GET /rest/api/3/project/search': () => new Response('{}', { status: 403 }) }), creds, { publicApi: 'http://192.168.1.5:3005' });
        const warnings = (await plugin.status(ctx)).warnings ?? [];
        expect(warnings.join('\n')).toContain('Jira cannot reach this server');
        expect(warnings.join('\n')).toContain('Could not list projects');
    });

    it('lists open tickets as work items (no pull requests on Jira), real people, and labels', async () => {
        const { plugin, ctx } = setup();
        const items = await plugin.workSource!.listWorkItems(ctx, 'PROJ', 'issue');
        expect(items).toEqual([{ number: 12, title: 'Login is slow', url: 'https://acme.atlassian.net/browse/PROJ-12', author: 'Alice', updatedAt: '2026-10-18T10:00:00.000+0000', kind: 'issue', labels: ['backend'], body: 'It takes ages' }]);
        expect(await plugin.workSource!.listWorkItems(ctx, 'PROJ', 'pull_request')).toEqual([]);
        expect((await plugin.workSource!.listPeople(ctx)).map((person) => person.login)).toEqual(['Alice']);
        expect(await plugin.workSource!.listLabels(ctx, 'PROJ')).toEqual(['backend', 'urgent']);
    });

    it('a quote in a project key cannot break out of the query', async () => {
        const { plugin, ctx, jira } = setup();
        await plugin.workSource!.listWorkItems(ctx, 'PROJ" OR project = "SECRET', 'issue');
        const query = jira.calls.find((call) => call.path === '/rest/api/3/search/jql')!.body.jql as string;
        expect(query).toContain('project = "PROJ OR project = SECRET"');
        expect(query.match(/"/g)).toHaveLength(2);
    });

    it('exposes projects for policy overlays, keyed like the scopes', async () => {
        const { plugin, ctx } = setup(fakeJira({ 'GET /rest/api/3/issue/PROJ-12': () => ({ key: 'PROJ-12', fields: { project: { id: '1', key: 'PROJ', name: 'Platform' } } }) }));
        expect(await plugin.workSource!.listProjects!(ctx)).toEqual([
            { id: 'PROJ', title: 'Platform (PROJ)', url: 'https://acme.atlassian.net/browse/PROJ', owner: 'acme.atlassian.net' },
            { id: 'OPS', title: 'Operations (OPS)', url: 'https://acme.atlassian.net/browse/OPS', owner: 'acme.atlassian.net' },
        ]);
        // A ticket belongs to exactly its own project: that is what makes a per-project policy narrow a project's tickets.
        expect(await plugin.workSource!.projectsOfItem!(ctx, 'PROJ', 12, 'issue')).toEqual([
            { id: 'PROJ', title: 'Platform (PROJ)', url: 'https://acme.atlassian.net/browse/PROJ', owner: 'acme.atlassian.net' },
        ]);
    });

    it('an unreadable ticket has no project membership, and never fails the caller', async () => {
        const { plugin, ctx } = setup(fakeJira({ 'GET /rest/api/3/issue/PROJ-99': () => new Response('{}', { status: 403 }) }));
        expect(await plugin.workSource!.projectsOfItem!(ctx, 'PROJ', 99, 'issue')).toEqual([]);
    });
});

describe('Jira webhooks through the platform', () => {
    const payload = {
        webhookEvent: 'comment_created',
        issue: { id: '1', key: 'PROJ-12', fields: { summary: 'Login is slow', project: { key: 'PROJ' }, labels: [] } },
        comment: { id: '9', author: { accountId: 'acc-alice', displayName: 'Alice' }, body: '[~accountid:acc-bot] please fix' },
    };
    const raw = JSON.stringify(payload);

    it('authenticates, parses and rewrites the mention of the bot to its handle', async () => {
        const { plugin, ctx } = setup();
        const events = await plugin.workSource!.handleWebhook(ctx, { headers: { 'x-hub-signature': signature(SECRET, raw) }, rawBody: raw });
        expect(events[0]).toMatchObject({ type: 'work', work: { scope: 'PROJ', number: 12 }, trigger: { event: 'issue_comment', commentBody: '@atlas-bot please fix' } });
    });

    it('works with the token in the URL', async () => {
        const { plugin, ctx } = setup();
        const events = await plugin.workSource!.handleWebhook(ctx, { headers: {}, rawBody: raw, query: { token: SECRET } });
        expect(events[0].type).toBe('work');
    });

    it('refuses unauthenticated deliveries BEFORE parsing, malformed bodies, and a platform that is not connected', async () => {
        const { plugin, ctx } = setup();
        await expect(plugin.workSource!.handleWebhook(ctx, { headers: {}, rawBody: raw })).rejects.toBeInstanceOf(WebhookAuthError);
        await expect(plugin.workSource!.handleWebhook(ctx, { headers: {}, rawBody: 'not json', query: { token: 'wrong' } })).rejects.toBeInstanceOf(WebhookAuthError);
        await expect(plugin.workSource!.handleWebhook(ctx, { headers: {}, rawBody: 'not json', query: { token: SECRET } })).rejects.toBeInstanceOf(WebhookFormatError);
        const none = setup(fakeJira(), null);
        await expect(none.plugin.workSource!.handleWebhook(none.ctx, { headers: {}, rawBody: raw, query: { token: SECRET } })).rejects.toBeInstanceOf(WebhookAuthError);
    });
});

describe('Jira gateway', () => {
    const gateway = (plugin: JiraPlatformPlugin) => plugin.workSource!.gateway;

    it('references look like PROJ-12 and reactions do nothing', async () => {
        const { plugin, jira } = setup();
        expect(gateway(plugin).formatRef('PROJ', 12)).toBe('PROJ-12');
        await gateway(plugin).react('PROJ', { issueNumber: 12, commentId: 1 }, 'eyes');
        expect(jira.fetchImpl).not.toHaveBeenCalled();
    });

    it('writes one comment per marker and edits it in place on every later call', async () => {
        const { plugin, jira } = setup();
        const marker = '<!-- agent-platform:job:abc -->';
        const first = await gateway(plugin).upsertComment('PROJ', 12, marker, '👀 **Atlas** picked this up');
        const second = await gateway(plugin).upsertComment('PROJ', 12, marker, '✅ **Atlas** finished: https://github.com/acme/app/pull/3');
        expect(second).toBe(first);
        expect(jira.comments.get('PROJ-12')).toHaveLength(1);
        const stored = JSON.stringify(jira.comments.get('PROJ-12')![0].body);
        expect(stored).toContain('finished');
        expect(stored).toContain('agent-platform:job:abc'); // the searchable marker line
        expect(stored).not.toContain('<!--');
        expect(jira.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/comment'))).toHaveLength(1);
    });

    it('finds its comment again after a restart (empty cache) by scanning for the marker', async () => {
        const first = setup();
        const marker = '<!-- agent-platform:job:xyz -->';
        const id = await gateway(first.plugin).upsertComment('PROJ', 5, marker, 'one');
        // A fresh process: same Jira, empty plugin store.
        const second = setup(first.jira);
        const again = await gateway(second.plugin).upsertComment('PROJ', 5, marker, 'two');
        expect(again).toBe(id);
        expect(first.jira.comments.get('PROJ-5')).toHaveLength(1);
        expect(JSON.stringify(first.jira.comments.get('PROJ-5')![0].body)).toContain('two');
    });

    it('writes a new comment when a person deleted the old one', async () => {
        const { plugin, jira } = setup();
        const marker = '<!-- agent-platform:job:del -->';
        await gateway(plugin).upsertComment('PROJ', 7, marker, 'one');
        jira.comments.set('PROJ-7', []); // deleted in Jira
        await gateway(plugin).upsertComment('PROJ', 7, marker, 'two');
        expect(jira.comments.get('PROJ-7')).toHaveLength(1);
        expect(JSON.stringify(jira.comments.get('PROJ-7')![0].body)).toContain('two');
    });

    it('different markers on one ticket are different comments', async () => {
        const { plugin, jira } = setup();
        await gateway(plugin).upsertComment('PROJ', 8, '<!-- agent-platform:job:a -->', 'job a');
        await gateway(plugin).upsertComment('PROJ', 8, '<!-- agent-platform:refused:jira:PROJ#8 -->', 'refused');
        expect(jira.comments.get('PROJ-8')).toHaveLength(2);
    });

    it('creates a follow-up ticket as a Task, or the first usable type when there is no Task', async () => {
        const created: unknown[] = [];
        const handlers = {
            'GET /rest/api/3/project/PROJ': () => ({ issueTypes: [{ id: '5', name: 'Sub-task', subtask: true }, { id: '3', name: 'Task' }, { id: '1', name: 'Bug' }] }),
            'POST /rest/api/3/issue': (_url: URL, body: unknown) => {
                created.push(body);
                return { id: '10050', key: 'PROJ-50' };
            },
        };
        const { plugin } = setup(fakeJira(handlers));
        const issue = await gateway(plugin).createIssue('PROJ', { title: 'Follow up', body: 'Details **here**' });
        expect(issue).toEqual({ number: 50, url: 'https://acme.atlassian.net/browse/PROJ-50' });
        expect(created[0]).toMatchObject({ fields: { project: { key: 'PROJ' }, issuetype: { id: '3' }, summary: 'Follow up', description: { type: 'doc' } } });

        const noTask = setup(fakeJira({ ...handlers, 'GET /rest/api/3/project/PROJ': () => ({ issueTypes: [{ id: '7', name: 'Story' }] }) }));
        await gateway(noTask.plugin).createIssue('PROJ', { title: 't', body: 'b' });
        expect((created[1] as { fields: { issuetype: { id: string } } }).fields.issuetype.id).toBe('7');

        const none = setup(fakeJira({ ...handlers, 'GET /rest/api/3/project/PROJ': () => ({ issueTypes: [{ id: '5', name: 'Sub-task', subtask: true }] }) }));
        await expect(gateway(none.plugin).createIssue('PROJ', { title: 't', body: 'b' })).rejects.toThrow('no ticket type');
    });

    it('reads a ticket for the agent\'s prompt, and null for one the bot cannot see', async () => {
        const handlers = { 'GET /rest/api/3/issue/PROJ-12': () => ({ key: 'PROJ-12', fields: { summary: 'Login is slow', labels: ['backend'], description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Takes 8 seconds' }] }] } } }) };
        const { plugin } = setup(fakeJira(handlers));
        expect(await gateway(plugin).getIssue('PROJ', 12)).toEqual({ title: 'Login is slow', body: 'Takes 8 seconds', labels: ['backend'], epic: null, parent: null, boards: [], context: { project: ['PROJ'], label: ['backend'] } });
        expect(await gateway(plugin).getIssue('PROJ', 99)).toBeNull();
    });

    it('reports the epic of a ticket (a parent that is an Epic), and only the parent for anything else', async () => {
        const ticket = (parent: unknown) => ({ 'GET /rest/api/3/issue/PROJ-12': () => ({ key: 'PROJ-12', fields: { summary: 's', labels: [], parent } }) });
        const underEpic = await gateway(setup(fakeJira(ticket({ key: 'PROJ-3', fields: { issuetype: { name: 'Epic' } } }))).plugin).getIssue('PROJ', 12);
        expect(underEpic).toMatchObject({ epic: 'PROJ-3', parent: 'PROJ-3' });
        const underStory = await gateway(setup(fakeJira(ticket({ key: 'PROJ-4', fields: { issuetype: { name: 'Story' } } }))).plugin).getIssue('PROJ', 12);
        expect(underStory).toMatchObject({ epic: null, parent: 'PROJ-4' });
    });

    it('says where a ticket sits in every dimension Jira has: project, board, epic, sprint, component, issue type, label', async () => {
        const handlers = {
            'GET /rest/api/3/issue/PROJ-12': () => ({
                key: 'PROJ-12',
                fields: {
                    summary: 's',
                    labels: ['backend'],
                    parent: { key: 'PROJ-3', fields: { issuetype: { name: 'Epic' } } },
                    components: [{ name: 'Checkout' }, { name: 'Cart' }],
                    issuetype: { name: 'Bug' },
                },
            }),
            'GET /rest/agile/1.0/board': () => ({ values: [{ id: 1, name: 'Platform board' }] }),
            'GET /rest/agile/1.0/issue/PROJ-12': () => ({ fields: { sprint: { name: 'Sprint 14' }, closedSprints: [{ name: 'Sprint 13' }] } }),
        };
        const issue = await gateway(setup(fakeJira(handlers)).plugin).getIssue('PROJ', 12);
        expect(issue?.context).toEqual({
            project: ['PROJ'],
            board: ['Platform board'],
            epic: ['PROJ-3'],
            sprint: ['Sprint 14', 'Sprint 13'],
            component: ['Checkout', 'Cart'],
            'issue-type': ['Bug'],
            label: ['backend'],
        });
    });

    it('declares its dimensions in the shared vocabulary, broad to specific', () => {
        const { plugin } = setup(fakeJira());
        const dimensions = plugin.workSource?.dimensions ?? [];
        expect(dimensions.map((dimension) => dimension.id)).toEqual(['project', 'board', 'epic', 'sprint', 'component', 'issue-type', 'label']);
        expect(dimensions.map((dimension) => dimension.rank)).toEqual([...dimensions.map((dimension) => dimension.rank)].sort((a, b) => a - b));
        expect(new Set(dimensions.map((dimension) => dimension.id)).size).toBe(dimensions.length);
    });

    it('explains itself when Jira is not connected', async () => {
        const { plugin } = setup(fakeJira(), null);
        await expect(gateway(plugin).getIssue('PROJ', 1)).rejects.toThrow('Jira is not connected');
    });

    it('maps Jira failures to messages a person can act on', async () => {
        const forbidden = setup(fakeJira({ 'GET /rest/api/3/label': () => new Response('{}', { status: 403 }) }));
        await expect(forbidden.plugin.workSource!.listLabels(forbidden.ctx, 'PROJ')).rejects.toThrow('not allowed');
        const limited = setup(fakeJira({ 'GET /rest/api/3/label': () => new Response('{}', { status: 429 }) }));
        await expect(limited.plugin.workSource!.listLabels(limited.ctx, 'PROJ')).rejects.toThrow('rate limiting');
        const down = setup({ ...fakeJira(), fetchImpl: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) });
        await expect(down.plugin.workSource!.listLabels(down.ctx, 'PROJ')).rejects.toThrow('Could not reach Jira');
    });
});

describe('Jira ticket actions', () => {
    const handlers = {
        'GET /rest/api/3/issue/PROJ-12/transitions': () => ({
            transitions: [
                { id: '31', name: 'Start progress', to: { name: 'In Progress' } },
                { id: '41', name: 'Done', to: { name: 'Done' } },
            ],
        }),
        'POST /rest/api/3/issue/PROJ-12/transitions': () => new Response(null, { status: 204 }),
        'GET /rest/api/3/issue/PROJ-12': () => ({ key: 'PROJ-12', fields: { status: { name: 'In Progress' } } }),
    };

    it('lists the transitions the workflow allows right now', async () => {
        const { plugin } = setup(fakeJira(handlers));
        expect(await plugin.operations.listTransitions!(undefined as never, 'PROJ', 12)).toEqual([
            { id: '31', name: 'Start progress', to: 'In Progress' },
            { id: '41', name: 'Done', to: 'Done' },
        ]);
    });

    it('posts the comment first, then applies the transition', async () => {
        const { plugin, jira } = setup(fakeJira(handlers));
        await plugin.operations.transitionItem!(undefined as never, 'PROJ', 12, { transitionId: '41', comment: 'Shipped in #8' });
        const methods = jira.calls.filter((call) => call.path.includes('PROJ-12')).map((call) => `${call.method} ${call.path}`);
        expect(methods).toContain('POST /rest/api/3/issue/PROJ-12/comment');
        expect(methods).toContain('POST /rest/api/3/issue/PROJ-12/transitions');
        const transition = jira.calls.find((call) => call.method === 'POST' && call.path.endsWith('/transitions'));
        expect(transition?.body).toEqual({ transition: { id: '41' } });
        expect(JSON.stringify(jira.comments.get('PROJ-12'))).toContain('Shipped in #8');
    });

    it('adds a plain comment and links to it, and reports the current status', async () => {
        const { plugin } = setup(fakeJira(handlers));
        const comment = await plugin.operations.addIssueComment!(undefined as never, 'PROJ', 12, 'Looks good');
        expect(comment.url).toContain('https://acme.atlassian.net/browse/PROJ-12?focusedCommentId=');
        expect(await plugin.workSource!.gateway.itemStatus?.('PROJ', 12)).toBe('In Progress');
    });

    it('reports auth and permission gaps for the health card', async () => {
        const { plugin, ctx } = setup(fakeJira({
            ...handlers,
            'GET /rest/api/3/mypermissions': () => ({ permissions: { BROWSE_PROJECTS: { havePermission: true }, ADD_COMMENTS: { havePermission: true }, CREATE_ISSUES: { havePermission: true }, TRANSITION_ISSUES: { havePermission: false }, EDIT_ISSUES: { havePermission: true } } }),
        }));
        const health = await plugin.health(ctx);
        expect(health.auth).toEqual({ ok: true, message: 'Signed in as Atlas Bot' });
        expect(health.permissions.gaps).toEqual([{ permission: 'TRANSITION_ISSUES', effect: 'move a ticket through its workflow' }]);
        expect(health.permissions.granted).toContain('BROWSE_PROJECTS');
    });
});

describe('Jira delivery replay', () => {
    const payload = {
        webhookEvent: 'comment_created',
        issue: { id: '1', key: 'PROJ-12', fields: { summary: 'Login is slow', project: { key: 'PROJ' }, labels: [] } },
        comment: { id: '9', author: { accountId: 'acc-alice', displayName: 'Alice' }, body: 'please fix' },
    };

    it('keeps the delivery it parsed and re-parses it on replay', async () => {
        const { plugin, ctx, kv } = setup();
        const raw = JSON.stringify(payload);
        const events = await plugin.workSource!.handleWebhook(ctx, { headers: { 'x-hub-signature': signature(SECRET, raw) }, rawBody: raw });
        const deliveryId = events[0]!.deliveryId;

        expect((kv.get('recent-webhook-deliveries') as Array<{ deliveryId: string }>).some((entry) => entry.deliveryId === deliveryId)).toBe(true);
        const replay = await plugin.operations.replayWebhookDelivery!(ctx, deliveryId);

        expect(replay).toMatchObject({ deliveryId, event: 'comment_created', payloadSummary: 'PROJ-12 · Login is slow' });
        expect(replay.events[0]).toMatchObject({ type: 'work' });
        expect(replay.notes[0]).toContain('no job is started');
    });

    it('fails clearly for a delivery it no longer keeps', async () => {
        const { plugin, ctx } = setup();
        await expect(plugin.operations.replayWebhookDelivery!(ctx, 'gone')).rejects.toThrow(/not kept for replay/);
    });
});
