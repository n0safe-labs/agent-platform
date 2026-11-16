import { describe, expect, it } from 'vitest';
import { WebhookAuthError } from '@agent-platform/plugin-sdk';
import { GitlabPlatformPlugin, botFrom, deliveryAuthentic, renderPatch } from './gitlab.plugin';

interface Call { method: string; url: string; body?: any }

/** A fake GitLab: routes by method + path, records every call. */
function setup(routes: Record<string, (call: Call) => unknown>, creds: Record<string, unknown> | null = { baseUrl: 'https://gl.test', token: 'glpat-secret-token-value', webhookSecret: 'whsec-1234567890' }) {
    const calls: Call[] = [];
    const fetchImpl = (async (input: string, init: RequestInit = {}) => {
        const url = new URL(input);
        const call: Call = { method: init.method ?? 'GET', url: url.pathname.replace('/api/v4', '') + url.search, body: init.body ? JSON.parse(String(init.body)) : undefined };
        calls.push(call);
        const handler = routes[`${call.method} ${url.pathname.replace('/api/v4', '')}`];
        if (!handler) return new Response('not found', { status: 404 });
        return new Response(JSON.stringify(handler(call)), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const store = new Map<string, unknown>(creds ? [['credentials', creds]] : []);
    const ctx = {
        fetch: fetchImpl,
        store: { get: async (key: string) => store.get(key) ?? null, set: async (key: string, value: unknown) => void store.set(key, value) },
        logger: { warn: () => undefined },
        notify: () => undefined,
        urls: { api: 'http://api', web: 'http://web', publicApi: 'https://hooks.example.com' },
    };
    const registry = { context: async () => ctx, register: () => undefined };
    return { plugin: new GitlabPlatformPlugin(registry as never), ctx: ctx as never, calls };
}

describe('GitLab plugin', () => {
    it('refuses a delivery without the right secret token, before reading its body', async () => {
        const { plugin, ctx } = setup({});
        await expect(plugin.workSource.handleWebhook(ctx, { headers: {}, rawBody: 'not json' })).rejects.toBeInstanceOf(WebhookAuthError);
        await expect(plugin.workSource.handleWebhook(ctx, { headers: { 'x-gitlab-token': 'wrong' }, rawBody: '{}' })).rejects.toBeInstanceOf(WebhookAuthError);
        expect(deliveryAuthentic('whsec-1234567890', { 'x-gitlab-token': 'whsec-1234567890' })).toBe(true);
        expect(deliveryAuthentic('', { 'x-gitlab-token': '' })).toBe(false);
    });

    it('turns a comment into an event whose actor role comes from GitLab, not from the webhook', async () => {
        const { plugin, ctx, calls } = setup({
            'GET /user': () => ({ id: 99, username: 'atlas-bot', name: 'Atlas' }),
            'GET /projects/grp%2Fapp/members/all/5': () => ({ access_level: 40 }),
        });
        const payload = { object_kind: 'note', project: { path_with_namespace: 'grp/app' }, user: { id: 5, username: 'ann' }, object_attributes: { id: 1, note: '@atlas-bot go', noteable_type: 'Issue' }, issue: { iid: 3, title: 'T' } };
        const [event] = await plugin.workSource.handleWebhook(ctx, { headers: { 'x-gitlab-token': 'whsec-1234567890' }, rawBody: JSON.stringify(payload) });
        expect(event).toMatchObject({ type: 'work', trigger: { actor: 'ann', authorAssociation: 'MEMBER' }, work: { scope: 'grp/app', number: 3 } });
        expect(calls.some((c) => c.url.includes('/members/all/5'))).toBe(true);
    });

    it('a failed role lookup means no role (the policy then refuses), never a trusted default', async () => {
        const { plugin, ctx } = setup({ 'GET /user': () => ({ id: 99, username: 'atlas-bot' }) });
        const payload = { object_kind: 'issue', project: { path_with_namespace: 'grp/app' }, user: { id: 8, username: 'stranger' }, object_attributes: { iid: 1, action: 'open', description: '@atlas-bot' } };
        const [event] = await plugin.workSource.handleWebhook(ctx, { headers: { 'x-gitlab-token': 'whsec-1234567890' }, rawBody: JSON.stringify(payload) });
        expect(event).toMatchObject({ trigger: { authorAssociation: 'NONE' } });
    });

    it('opens a DRAFT merge request on the project and finds an existing one by branch', async () => {
        const { plugin, calls } = setup({
            'POST /projects/grp%2Fapp/merge_requests': () => ({ iid: 12, web_url: 'https://gl.test/grp/app/-/merge_requests/12' }),
            'GET /projects/grp%2Fapp/merge_requests': () => [{ iid: 4, web_url: 'https://gl.test/mr/4' }],
        });
        const gateway = plugin.codeHost.gateway;
        expect(await gateway.createPullRequest('grp/app', { title: 'Fix', head: 'agent/issue-1/x', base: 'main', body: 'b', draft: true })).toEqual({ number: 12, url: 'https://gl.test/grp/app/-/merge_requests/12' });
        expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ title: 'Draft: Fix', source_branch: 'agent/issue-1/x', target_branch: 'main' });
        expect(await gateway.findOpenPullRequest('grp/app', 'agent/issue-1/x')).toEqual({ number: 4, url: 'https://gl.test/mr/4' });
        expect(gateway.changeRef?.(12)).toBe('refs/merge-requests/12/head');
    });

    it('edits its note in place by marker, on the right kind of item', async () => {
        const marker = '<!-- agent-platform:job:1 -->';
        const { plugin, calls } = setup({
            'GET /projects/grp%2Fapp/merge_requests/3/notes': () => [{ id: 70, body: `old\n\n${marker}` }, { id: 71, body: 'someone else' }],
            'PUT /projects/grp%2Fapp/merge_requests/3/notes/70': () => ({ id: 70, body: 'x' }),
        });
        expect(await plugin.workSource.gateway.upsertComment('grp/app', 3, marker, 'new', undefined, 'pull_request')).toBe(70);
        expect(calls.find((c) => c.method === 'PUT')?.body.body).toBe(`new\n\n${marker}`);
        expect(calls.some((c) => c.method === 'POST')).toBe(false);
    });

    it('gives git the token without exposing it, and never needs it on a per-repository basis', async () => {
        const { plugin } = setup({ 'GET /projects/grp%2Fsub%2Fapp': () => ({ id: 1, path_with_namespace: 'grp/sub/app', default_branch: 'trunk', web_url: 'x' }) });
        const access = await plugin.codeHost.gateway.access('grp/sub/app', 'write');
        expect(access.cloneUrl).toBe('https://gl.test/grp/sub/app.git');
        expect(access.defaultBranch).toBe('trunk');
        expect(access.secrets).toContain('glpat-secret-token-value');
        expect(JSON.stringify(access.gitEnv)).not.toContain('glpat-secret-token-value');
    });

    it('is not connected without credentials, and says what to do', async () => {
        const { plugin, ctx } = setup({}, null);
        expect(await plugin.getBot(ctx)).toBeNull();
        expect((await plugin.status(ctx)).configured).toBe(false);
        await expect(plugin.codeHost.gateway.access('a/b', 'read')).rejects.toThrow(/not connected/);
    });

    it('builds the bot from the account and renders a merge request diff as a patch', () => {
        expect(botFrom({ id: 9, username: 'atlas-bot', name: 'Atlas' })).toMatchObject({ handle: '@atlas-bot', botLogin: 'atlas-bot', assignee: { id: 9 }, triggerLabel: 'atlas-bot' });
        expect(renderPatch([{ old_path: 'a.ts', new_path: 'a.ts', diff: '@@ -1 +1 @@\n-a\n+b\n' }])).toContain('--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@');
        expect(renderPatch([{ old_path: 'n.ts', new_path: 'n.ts', diff: '@@\n+x\n', new_file: true }])).toContain('--- /dev/null');
    });
});

describe('GitLab merge-request review actions', () => {
    const mr = { iid: 12, title: 'Fix login', web_url: 'https://gl.test/grp/app/-/merge_requests/12' };

    it('approves a merge request and withdraws the approval', async () => {
        const { plugin, calls } = setup({
            'GET /projects/grp%2Fapp/merge_requests/12': () => mr,
            'POST /projects/grp%2Fapp/merge_requests/12/approve': () => ({ approved: true }),
            'POST /projects/grp%2Fapp/merge_requests/12/unapprove': () => ({ approved: false }),
        });
        expect(await plugin.operations.submitPullRequestReview!(undefined as never, 'grp/app', 12, { event: 'APPROVE' })).toEqual({ state: 'APPROVED', url: mr.web_url });
        await plugin.operations.revokePullRequestReview!(undefined as never, 'grp/app', 12);
        expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
            'GET /projects/grp%2Fapp/merge_requests/12',
            'POST /projects/grp%2Fapp/merge_requests/12/approve',
            'POST /projects/grp%2Fapp/merge_requests/12/unapprove',
        ]);
    });

    it('posts a note for a comment or a change request, since GitLab has no request-changes state', async () => {
        const { plugin, calls } = setup({
            'GET /projects/grp%2Fapp/merge_requests/12': () => mr,
            'POST /projects/grp%2Fapp/merge_requests/12/notes': () => ({ id: 5, body: 'x' }),
        });
        expect(await plugin.operations.submitPullRequestReview!(undefined as never, 'grp/app', 12, { event: 'REQUEST_CHANGES', body: 'Please add a test' })).toEqual({ state: 'COMMENTED', url: mr.web_url });
        expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ body: '**Changes requested**\n\nPlease add a test' });
        await expect(plugin.operations.submitPullRequestReview!(undefined as never, 'grp/app', 12, { event: 'COMMENT' })).rejects.toThrow(/needs a note body/);
    });

    it('lists approvals as reviews and reports the status of a merge request', async () => {
        const { plugin } = setup({
            'GET /projects/grp%2Fapp/merge_requests': () => [mr],
            'GET /projects/grp%2Fapp/merge_requests/12/approvals': () => ({ approved_by: [{ user: { username: 'ada' } }] }),
            'GET /projects/grp%2Fapp/merge_requests/12': () => ({ ...mr, state: 'opened' }),
        });
        const reviews = await plugin.operations.listPullRequestReviews!(undefined as never, 'grp/app', 5);
        expect(reviews).toEqual([{ number: 12, title: 'Fix login', author: 'ada', state: 'APPROVED', submittedAt: null, body: '', url: `${mr.web_url}#approvals` }]);
        expect(await plugin.workSource!.gateway.itemStatus?.('grp/app', 12, undefined, 'pull_request')).toBe('opened');
    });
});

describe('GitLab merge-request approval rules', () => {
    it('lists each rule with its eligible approvers and what is left', async () => {
        const { plugin, ctx, calls } = setup({
            'GET /projects/grp%2Fapp/merge_requests/12/approvals': () => ({ approvals_required: 2, approvals_left: 1, approved_by: [{ user: { username: 'ann' } }] }),
            'GET /projects/grp%2Fapp/merge_requests/12/approval_state': () => ({
                rules: [
                    { id: 1, name: 'Backend', approvals_required: 1, approved_by: [{ username: 'ann' }], eligible_approvers: [{ username: 'ann' }, { username: 'bob' }] },
                    { id: 2, name: 'Security', approvals_required: 1, approved_by: [], groups: [{ name: 'security' }] },
                ],
            }),
        });

        const summary = await plugin.operations.pullRequestApprovalRules!(ctx, 'grp/app', 12);

        expect(summary).toMatchObject({ number: 12, approvalsRequired: 2, approvalsLeft: 1, approvedBy: ['ann'] });
        expect(summary!.rules).toEqual([
            { id: 1, name: 'Backend', approvalsRequired: 1, approvedBy: ['ann'], eligible: ['ann', 'bob'], remaining: 0 },
            { id: 2, name: 'Security', approvalsRequired: 1, approvedBy: [], eligible: ['security'], remaining: 1 },
        ]);
        expect(calls.map((call) => call.url)).toContain('/projects/grp%2Fapp/merge_requests/12/approval_state');
    });

    it('reports an instance without the endpoints instead of failing the page', async () => {
        const { plugin, ctx } = setup({});

        const summary = await plugin.operations.pullRequestApprovalRules!(ctx, 'grp/app', 12);

        expect(summary!.rules).toEqual([]);
        expect(summary!.notes.join(' ')).toContain('does not expose approval rules');
    });
});
