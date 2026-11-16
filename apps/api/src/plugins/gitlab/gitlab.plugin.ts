import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
    SDK_VERSION,
    WebhookAuthError,
    WebhookFormatError,
    parseManifest,
    type BotIdentity,
    type CodeGateway,
    type CodeHostFacet,
    type ConfigField,
    type CredentialRotation,
    type ExistingBotConnector,
    type HostStatus,
    type PlatformHealthReport,
    type PlatformPermissionRequest,
    type PlatformPlugin,
    type PlatformApprovalSummary,
    type PlatformPullRequestReview,
    type PlatformOperations,
    type PluginContext,
    type PluginHttpRequest,
    type PluginHttpResponse,
    type ReviewFinding,
    type ReviewPublisher,
    type TargetType,
    type WebhookDelivery,
    type WorkGateway,
    type WorkItem,
    type WorkSourceFacet,
} from '@agent-platform/plugin-sdk';
import { httpAuthEnv } from '@/core/git/git-runner';
import { safeEqual } from '@/core/auth/token';
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { GitlabInsight } from './gitlab-insight';
import { gitlabTicketAssets } from './gitlab.ticket-assets';
import { GitlabClient, GitlabError, normaliseBase, type GitlabCredentials, type GitlabUser, type ItemPath } from './gitlab.client';
import { associationOf, parseGitlabWebhook } from './webhook-parser';

const CREDENTIALS_KEY = 'credentials';
const BOT_TTL_MS = 5 * 60 * 1000;
const REACTIONS: Record<string, string> = { eyes: 'eyes', rocket: 'rocket', '+1': 'thumbsup', confused: 'confused', hooray: 'tada' };
const pathOf = (kind?: TargetType): ItemPath => (kind === 'pull_request' ? 'merge_requests' : 'issues');

/** `Atlas Bot` -> `atlas-bot`. GitLab users already have a username, which is what people @mention. */
export function botFrom(user: GitlabUser): BotIdentity {
    const slug = user.username;
    return {
        name: user.name || user.username,
        slug,
        handle: `@${slug}`,
        mentionHandles: [`@${slug}`],
        triggerLabel: slug,
        triageLabel: `${slug}-review`,
        botLogin: user.username,
        avatarUrl: user.avatar_url ?? '',
        ownerLogin: null,
        // Assigning an issue or merge request to the bot's own account hands it over.
        assignee: { login: user.username, id: user.id },
        speaksAs: 'app',
        speakerLogin: user.username,
    };
}

/** The shared secret in `X-Gitlab-Token`, compared in constant time. */
export function deliveryAuthentic(secret: string, headers: Record<string, string | undefined>): boolean {
    const token = headers['x-gitlab-token'];
    return Boolean(secret && token && safeEqual(token.trim(), secret));
}

const SEVERITY_ICON: Record<ReviewFinding['severity'], string> = { critical: '🛑', major: '⚠️', minor: '💡', info: 'ℹ️' };

/** Unified diff text of a merge request's per-file diffs. */
export function renderPatch(diffs: Array<{ old_path: string; new_path: string; diff: string; new_file?: boolean; deleted_file?: boolean }>): string {
    return diffs
        .map((file) => `diff --git a/${file.old_path} b/${file.new_path}\n--- ${file.new_file ? '/dev/null' : `a/${file.old_path}`}\n+++ ${file.deleted_file ? '/dev/null' : `b/${file.new_path}`}\n${file.diff}`)
        .join('\n');
}

/**
 * GitLab (gitlab.com or self-managed) as a platform: a source of work AND a code host. The bot is an ordinary GitLab
 * account (a service account or a user) with an access token; people mention, label or assign it like a teammate, and it
 * works in the project the work is in, opening a draft merge request. Credentials are kept encrypted in the plugin's
 * own store; nothing is configured through environment variables.
 */
@Injectable()
export class GitlabPlatformPlugin implements PlatformPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'gitlab',
        kind: 'platform',
        provides: ['work-source', 'code-host'],
        name: 'GitLab',
        description: 'Issues and merge requests on GitLab as a source of work, and projects as code: mention, label or assign the bot account and it opens a draft merge request.',
        version: '1.0.0',
        sdk: SDK_VERSION,
        homepage: 'https://about.gitlab.com',
        config: [],
    });

    readonly workSource: WorkSourceFacet;
    readonly codeHost: CodeHostFacet;
    /** Merge-request review actions and tickets comments, done by hand from the platform page. */
    readonly operations: PlatformOperations;
    /** Attachments and external links, for the ticket-mirror sync. */
    readonly ticketAssets = gitlabTicketAssets(async () => (await this.client()).client);
    private readonly bots = new Map<string, { at: number; bot: BotIdentity }>();

    constructor(private readonly registry: PluginRegistry) {
        const work: WorkGateway = {
            upsertComment: (scope, number, marker, body, _hint, kind) => this.upsertComment(scope, number, marker, body, kind),
            react: (scope, target, reaction, _hint, kind) => this.react(scope, target, reaction, kind),
            createIssue: async (scope, input) => {
                const { client } = await this.client();
                const created = await client.createIssue(scope, input.title.slice(0, 250), input.body);
                return { number: created.iid, url: created.web_url };
            },
            getIssue: (scope, number, _hint, kind) => this.getItem(scope, number, kind),
            itemStatus: async (scope, number, _hint, kind) => {
                const { client } = await this.client();
                const item = await client.item(scope, pathOf(kind), number);
                return item?.state ?? null;
            },
            // GitLab writes issues as `group/project#7` and merge requests as `group/project!7`; without a kind it is an issue.
            formatRef: (scope, number) => `${scope}#${number}`,
        };
        this.workSource = {
            gateway: work,
            dimensions: [
                { id: 'group', label: 'Group', hint: 'Every project inside a group (and its subgroups\' prefix).', example: 'acme', rank: 10 },
                { id: 'project', label: 'Project', hint: 'The GitLab project the issue or merge request is in.', example: 'acme/portal', rank: 20 },
                { id: 'milestone', label: 'Milestone', hint: 'The milestone the item belongs to.', example: 'v2.0', rank: 40 },
                { id: 'epic', label: 'Epic', hint: 'The epic the issue is in, as &number (GitLab tiers with epics only).', example: '&12', rank: 50 },
                { id: 'label', label: 'Label', hint: 'A label the item carries.', example: 'backend', rank: 70 },
            ],
            dimensionValues: async (ctx, dimension, scope) => {
                if (dimension === 'group' || dimension === 'project') {
                    const scopes = await this.listScopes(ctx);
                    if (dimension === 'project') return scopes.map((entry) => ({ value: entry.id }));
                    return [...new Set(scopes.filter((entry) => entry.id.includes('/')).map((entry) => entry.id.slice(0, entry.id.lastIndexOf('/'))))].sort().map((value) => ({ value }));
                }
                if (dimension === 'label' && scope) return (await (await this.client(ctx)).client.labels(scope)).map((label) => ({ value: label.name }));
                return [];
            },
            handleWebhook: (ctx, delivery) => this.handleWebhook(ctx, delivery),
            listScopes: (ctx) => this.listScopes(ctx),
            listPeople: (ctx) => this.listPeople(ctx),
            verifyPerson: (ctx, id) => this.verifyPerson(ctx, id),
            listWorkItems: (ctx, scope, kind) => this.listWorkItems(ctx, scope, kind),
            search: async (ctx, input) => {
                const { client } = await this.client(ctx);
                const limit = Math.min(Math.max(1, input.limit ?? 10), 20);
                const hits = await client.searchIssues(input.query.trim(), limit);
                return {
                    items: hits.slice(0, limit).map((hit) => {
                        const reference = hit.references?.full ?? '';
                        const hash = reference.lastIndexOf('#');
                        return {
                            scope: hash > 0 ? reference.slice(0, hash) : '',
                            number: hash > 0 ? Number(reference.slice(hash + 1)) : hit.iid,
                            title: hit.title,
                            url: hit.web_url,
                            kind: 'issue' as const,
                            state: hit.state ?? null,
                            updatedAt: hit.updated_at ?? null,
                        };
                    }),
                    notes: hits.some((hit) => !hit.references?.full) ? ['Some results did not say which project they belong to.'] : [],
                };
            },
            listLabels: async (ctx, scope) => (await (await this.client(ctx)).client.labels(scope)).map((label) => label.name),
            ensureLabels: (ctx, scope) => this.ensureLabels(ctx, scope),
        };
        const code: CodeGateway = {
            access: (repo, mode) => this.access(repo, mode),
            changeRef: (number) => `refs/merge-requests/${number}/head`,
            findOpenPullRequest: async (repo, head) => {
                const { client } = await this.client();
                const found = (await client.openMergeRequestFrom(repo, head))[0];
                return found ? { number: found.iid, url: found.web_url } : null;
            },
            createPullRequest: async (repo, input) => {
                const { client } = await this.client();
                const created = await client.createMergeRequest(repo, {
                    source_branch: input.head,
                    target_branch: input.base,
                    // `Draft:` is how GitLab marks a merge request not ready to merge.
                    title: input.draft ? `Draft: ${input.title}` : input.title,
                    description: input.body,
                    ...(input.labels?.length ? { labels: input.labels.join(',') } : {}),
                });
                return { number: created.iid, url: created.web_url };
            },
            review: this.reviewPublisher(),
            insight: new GitlabInsight(async () => (await this.client()).client),
        };
        this.codeHost = {
            gateway: code,
            listRepositories: async (ctx) =>
                (await (await this.client(ctx)).client.projects()).map((project) => ({ fullName: project.path_with_namespace, private: project.visibility !== 'public', defaultBranch: project.default_branch ?? null })),
            listBranches: async (ctx, repo) => (await this.client(ctx)).client.branches(repo),
        };
        this.operations = {
            // GitLab has no Actions, deployments or releases in this sense: the overview is empty and says so.
            overview: async () => ({
                repository: '',
                actions: [],
                deployments: [],
                releases: [],
                security: { dependabot: null, codeScanning: null, secretScanning: null, notes: ['GitLab has no Actions workflows, deployments or releases in this shape.'], dependabotAlerts: [], codeScanningAlerts: [], secretScanningAlerts: [] },
            }),
            listPullRequestReviews: async (ctx, repo, limit = 5) => {
                const { client } = await this.client(ctx);
                const mergeRequests = (await client.listMergeRequests(repo, { state: 'all', per_page: Math.min(Math.max(1, limit), 20) })) ?? [];
                const out: PlatformPullRequestReview[] = [];
                for (const mr of mergeRequests) {
                    const approvals = await client.mergeRequestApprovals(repo, mr.iid).catch(() => null);
                    for (const approval of approvals?.approved_by ?? []) {
                        out.push({
                            number: mr.iid,
                            title: mr.title,
                            author: approval.user?.username ?? 'unknown',
                            state: 'APPROVED',
                            submittedAt: null,
                            body: '',
                            url: `${mr.web_url}#approvals`,
                        });
                    }
                }
                return out;
            },
            submitPullRequestReview: async (ctx, repo, number, input) => {
                const { client } = await this.client(ctx);
                const item = await client.item(repo, 'merge_requests', number);
                const body = input.body?.trim() ?? '';
                if (input.event === 'APPROVE') {
                    await client.approveMergeRequest(repo, number);
                    return { state: 'APPROVED', url: item?.web_url ?? null };
                }
                if (!body) throw new GitlabError('GitLab needs a note body for a comment or a change request', 400);
                // GitLab has no request-changes state: the note says it plainly, so people see the decision in the thread.
                const text = input.event === 'REQUEST_CHANGES' ? `**Changes requested**\n\n${body}` : body;
                await client.createNote(repo, 'merge_requests', number, text);
                return { state: 'COMMENTED', url: item?.web_url ?? null };
            },
            revokePullRequestReview: async (ctx, repo, number) => {
                const { client } = await this.client(ctx);
                await client.unapproveMergeRequest(repo, number);
            },
            /** Approval rules plus who has approved, read-only; a missing endpoint (CE) is reported in notes, never fatal. */
            pullRequestApprovalRules: async (ctx, repo, number): Promise<PlatformApprovalSummary> => {
                const { client } = await this.client(ctx);
                const notes: string[] = [];
                const approvals = await client.mergeRequestApprovals(repo, number).catch((error: unknown) => {
                    notes.push(`Approvals: ${error instanceof Error ? error.message : String(error)}`);
                    return null;
                });
                const state = await client.mergeRequestApprovalState(repo, number).catch((error: unknown) => {
                    notes.push(`Approval rules: ${error instanceof Error ? error.message : String(error)}`);
                    return null;
                });
                if (state === null && notes.length === 0) notes.push('This GitLab instance does not expose approval rules for the merge request.');
                const rules = (state?.rules ?? []).map((rule) => {
                    const approvedBy = (rule.approved_by ?? []).map((user) => user.username ?? '').filter(Boolean);
                    const required = rule.approvals_required ?? 0;
                    return {
                        id: rule.id ?? null,
                        name: rule.name ?? 'Approval rule',
                        approvalsRequired: required,
                        approvedBy,
                        eligible: [...(rule.eligible_approvers ?? []).map((user) => user.username ?? ''), ...(rule.users ?? []).map((user) => user.username ?? ''), ...(rule.groups ?? []).map((group) => group.name ?? '')].filter(Boolean),
                        remaining: Math.max(0, required - approvedBy.length),
                    };
                });
                const approvedBy = [...new Set([...(approvals?.approved_by ?? []).map((entry) => entry.user?.username ?? '').filter(Boolean), ...rules.flatMap((rule) => rule.approvedBy)])];
                const approvalsRequired = approvals?.approvals_required ?? rules.reduce((sum, rule) => sum + rule.approvalsRequired, 0);
                return {
                    number,
                    approvalsRequired,
                    approvalsLeft: approvals?.approvals_left ?? Math.max(0, approvalsRequired - approvedBy.length),
                    approvedBy,
                    rules,
                    notes,
                };
            },
            addIssueComment: async (ctx, scope, number, body) => {
                const { client, creds } = await this.client(ctx);
                const note = await client.createNote(scope, 'issues', number, body);
                return { url: `${creds.baseUrl}/${scope}/-/issues/${number}#note_${note.id}` };
            },
            createIssue: async (ctx, scope, input) => {
                const { client } = await this.client(ctx);
                const created = await client.createIssue(scope, input.title.slice(0, 250), input.body, input.labels);
                return { number: created.iid, url: created.web_url };
            },
        };
    }

    onModuleInit(): void {
        this.registry.register(this, 'builtin');
    }

    // --------------------------------------------------------------------------------------- credentials & client
    private async credentials(ctx: PluginContext): Promise<GitlabCredentials | null> {
        return await ctx.store.get<GitlabCredentials>(CREDENTIALS_KEY);
    }

    private async client(ctx?: PluginContext): Promise<{ client: GitlabClient; creds: GitlabCredentials; ctx: PluginContext }> {
        const context = ctx ?? (await this.registry.context(this.manifest.id));
        const creds = await this.credentials(context);
        if (!creds) throw new GitlabError('GitLab is not connected: add the address and access token on the Platforms page', 400);
        return { client: new GitlabClient(creds, context.fetch), creds, ctx: context };
    }

    // ------------------------------------------------------------------------------------------------ the bot
    async getBot(ctx: PluginContext): Promise<BotIdentity | null> {
        const creds = await this.credentials(ctx);
        if (!creds) return null;
        const cacheKey = `${creds.baseUrl}|${creds.token.slice(-6)}`;
        const cached = this.bots.get(cacheKey);
        if (cached && Date.now() - cached.at < BOT_TTL_MS) return cached.bot;
        try {
            const bot = botFrom(await new GitlabClient(creds, ctx.fetch).user());
            this.bots.set(cacheKey, { at: Date.now(), bot });
            return bot;
        } catch (error) {
            ctx.logger.warn(`Could not read the GitLab bot account: ${error instanceof Error ? error.message : error}`);
            return cached?.bot ?? null;
        }
    }

    async status(ctx: PluginContext): Promise<HostStatus> {
        const creds = await this.credentials(ctx);
        if (!creds) return { configured: false, bot: null, installUrl: null, installed: false, appUrl: null, installations: [], repositories: [], scopes: [] };
        const bot = await this.getBot(ctx);
        const warnings: string[] = [];
        if (!isPublicUrl(ctx.urls.publicApi)) {
            warnings.push(`GitLab cannot reach this server (${ctx.urls.publicApi}). Mentions, labels and assignments are never delivered until PUBLIC_API_URL is a public https address; then register the webhook below on GitLab.`);
        }
        if (!creds.webhookSecret) warnings.push('No webhook secret is stored: every delivery from GitLab is refused.');
        let scopes: Awaited<ReturnType<GitlabPlatformPlugin['listScopes']>> = [];
        try {
            scopes = await this.listScopes(ctx);
        } catch (error) {
            warnings.push(`Could not list projects: ${error instanceof Error ? error.message : error}`);
        }
        return {
            configured: true,
            bot,
            installUrl: null,
            installed: scopes.length > 0,
            appUrl: creds.baseUrl,
            setupUrl: null,
            warnings,
            webhookHint: 'Register this address as a webhook on each project (or on a group), with the secret token you generated, and tick Issues events, Comments and Merge request events.',
            installations: [],
            repositories: [],
            scopes,
        };
    }

    /** Auth and role for the health card: GitLab does not report token scopes, only what the calls can do. */
    async health(ctx: PluginContext): Promise<PlatformHealthReport> {
        try {
            const { client } = await this.client(ctx);
            const me = await client.user();
            const projects = await client.projects().catch(() => []);
            const gaps: Array<{ permission: string; effect: string }> = [];
            if (projects.length === 0) gaps.push({ permission: 'Developer or above on a project', effect: 'comment on issues, open merge requests and approve them' });
            return {
                auth: { ok: true, message: `Signed in as @${me.username}` },
                permissions: { granted: projects.length ? [`Developer on ${projects.length} project(s)`] : [], gaps },
                notes: ['GitLab does not report the access token scopes; a token without the `api` scope is refused when a write is attempted.'],
            };
        } catch (error) {
            return { auth: { ok: false, message: error instanceof Error ? error.message : String(error) }, permissions: { granted: [], gaps: [] }, notes: [] };
        }
    }

    async permissionRequest(ctx: PluginContext, scope?: string | null): Promise<PlatformPermissionRequest> {
        const report = await this.health(ctx);
        const base = (await this.credentials(ctx))?.baseUrl?.replace(/\/+$/, '') ?? 'https://gitlab.com';
        const tokenUrl = `${base}/-/user_settings/personal_access_tokens`;
        const projectUrl = scope ? `${base}/${scope}/-/project_members` : `${base}/dashboard/projects`;
        return {
            scope: scope ?? null,
            granted: report.permissions.granted,
            gaps: report.permissions.gaps,
            steps: [
                { title: 'Check the access token scopes', detail: 'The token needs the `api` scope; GitLab does not report scopes, so a missing one only shows up as a 403 on the first write.', url: tokenUrl },
                { title: 'Give the bot a role on the project', detail: scope ? `In ${scope}, add the bot as Developer (or above).` : 'Add the bot as Developer (or above) on every project it works in.', url: projectUrl },
                { title: 'Register the webhook', detail: 'Add this dashboard’s webhook address to the project (or group) with the secret token and the Issues, Comments and Merge request events.', url: scope ? `${base}/${scope}/-/hooks` : `${base}/dashboard/hooks` },
            ],
            notes: report.notes,
        };
    }

    async sync(ctx: PluginContext) {
        const creds = await this.credentials(ctx);
        if (!creds) return { installations: 0, repositories: 0 };
        ctx.notify('directory');
        return { installations: 0, repositories: (await this.listScopes(ctx)).length };
    }

    readonly connect: ExistingBotConnector = {
        fields: [
            { type: 'url', key: 'baseUrl', label: 'GitLab address', required: true, default: 'https://gitlab.com', help: 'https://gitlab.com, or your self-managed instance.' },
            { type: 'secret', key: 'token', label: 'Access token', required: true, help: 'A personal, group or project access token of the bot account with the `api` scope. The bot must be Developer or above on the projects it works in.' },
            { type: 'secret', key: 'webhookSecret', label: 'Webhook secret token', required: true, generate: true, help: 'Press Generate, then paste it as the Secret token of the webhooks you register on GitLab: it is not shown again after you connect.' },
            { type: 'text', key: 'oauthClientId', label: 'OAuth application ID (optional)', help: 'Only to let people sign in to this dashboard with GitLab.' },
            { type: 'secret', key: 'oauthClientSecret', label: 'OAuth application secret (optional)', help: 'Of the same application. Its redirect URI is shown in the steps above.' },
        ] satisfies ConfigField[],
        groups: [
            {
                title: "The bot's GitLab account",
                description: 'A dedicated account (a service account is best): its username is what people @mention. Create an access token with the `api` scope for it.',
                keys: ['baseUrl', 'token'],
            },
            {
                title: "Authenticate GitLab's webhook",
                description: 'A long random string that goes in the Secret token of the webhooks you register on GitLab and proves the requests come from GitLab.',
                keys: ['webhookSecret'],
            },
            {
                title: 'Sign in with GitLab',
                description: 'Optional. Create an application (read_user scope) under Preferences, Applications, with the redirect URI shown in the steps above.',
                keys: ['oauthClientId', 'oauthClientSecret'],
                optional: true,
            },
        ],
        instructions: (ctx) => [
            'Create (or pick) a GitLab account for the bot: its username is what people @mention. Add it as Developer or above to the projects it should work in.',
            'As that account, create an access token with the `api` scope (Preferences, Access tokens; or a project/group access token), and fill in the form below.',
            `On GitLab, open Settings, Webhooks of a project (or a group), add the URL ${ctx.urls.publicApi}/webhooks/gitlab with your secret token, and tick Issues events, Comments and Merge request events.`,
            `To sign in to the dashboard with GitLab, create an application with the redirect URI ${ctx.urls.api}/auth/callback and the read_user scope.`,
            'Then bind scopes to code (Projects) and enable each project under Policies.',
        ],
        submit: async (ctx, values) => {
            const credentials: GitlabCredentials = {
                baseUrl: normaliseBase(values.baseUrl || 'https://gitlab.com'),
                token: (values.token ?? '').trim(),
                webhookSecret: (values.webhookSecret ?? '').trim(),
                ...(values.oauthClientId?.trim() ? { oauthClientId: values.oauthClientId.trim(), oauthClientSecret: (values.oauthClientSecret ?? '').trim() } : {}),
            };
            if (!credentials.token) throw new GitlabError('The access token is required', 400);
            if (credentials.webhookSecret.length < 12) throw new GitlabError('The webhook secret must be at least 12 characters (use a long random string)', 400);
            if (credentials.oauthClientId && !credentials.oauthClientSecret) throw new GitlabError('The OAuth application secret is required with its ID', 400);
            const client = new GitlabClient(credentials, ctx.fetch);
            // Proven with GitLab BEFORE anything is stored.
            const me = await client.user();
            if (me.state && me.state !== 'active') throw new GitlabError('That GitLab account is not active', 400);
            await ctx.store.set(CREDENTIALS_KEY, credentials, { encrypt: true });
            this.bots.clear();
            const warnings: string[] = [];
            if (!isPublicUrl(ctx.urls.publicApi)) warnings.push(`GitLab cannot reach this server (${ctx.urls.publicApi}). Set PUBLIC_API_URL to a public https address, then register the webhook on GitLab.`);
            if ((await client.projects().catch(() => [])).length === 0) warnings.push('The bot is not Developer or above on any project yet: add it to the projects it should work in.');
            ctx.notify('bot');
            return { bot: botFrom(me), warnings };
        },
    };

    /** Replace the access token (expired, revoked or leaked) without redoing the whole connection. */
    readonly rotate: CredentialRotation = {
        fields: [
            { type: 'secret', key: 'token', label: 'New access token', required: true, help: 'Created on GitLab for the bot account, with the `api` scope.' },
            { type: 'secret', key: 'webhookSecret', label: 'New webhook secret token (optional)', help: 'Leave it empty to keep the current one. If you change it, update the Secret token of the webhooks on GitLab too.' },
        ] satisfies ConfigField[],
        instructions: () => [
            'Sign in to GitLab as the bot account and create a new access token with the `api` scope. That click cannot be done for you.',
            'Paste it below. It is checked with GitLab first; the token in use is only replaced when it works.',
            'Then revoke the old token on GitLab, so a lost or leaked copy can no longer be used.',
        ],
        links: async (ctx) => {
            const creds = await this.credentials(ctx);
            return creds ? [{ label: 'GitLab access tokens', url: `${creds.baseUrl}/-/user_settings/personal_access_tokens` }] : [];
        },
        submit: async (ctx, values) => {
            const current = await this.credentials(ctx);
            if (!current) throw new GitlabError('GitLab is not connected yet: connect the bot first', 400);
            const token = (values.token ?? '').trim();
            if (!token) throw new GitlabError('The new access token is required', 400);
            const webhookSecret = (values.webhookSecret ?? '').trim() || current.webhookSecret;
            if (webhookSecret.length < 12) throw new GitlabError('The webhook secret must be at least 12 characters', 400);
            const credentials: GitlabCredentials = { ...current, token, webhookSecret };
            const me = await new GitlabClient(credentials, ctx.fetch).user();
            await ctx.store.set(CREDENTIALS_KEY, credentials, { encrypt: true });
            this.bots.clear();
            ctx.notify('bot');
            return { bot: botFrom(me), warnings: webhookSecret === current.webhookSecret ? [] : ['The webhook secret changed: update the Secret token of the webhooks registered on GitLab.'] };
        },
    };

    async handleHttp(ctx: PluginContext, request: PluginHttpRequest): Promise<PluginHttpResponse> {
        // Plugin routes are public at the HTTP layer; these read a private GitLab through the bot's token.
        if (!request.principal) return { type: 'json', status: 401, body: { ok: false, message: 'Sign in to read GitLab pipelines' } };
        const scope = (request.query.scope ?? '').trim();
        try {
            if (request.method === 'GET' && request.path === 'pipelines') {
                if (!scope) return { type: 'json', status: 400, body: { ok: false, message: 'A project is required (group/project)' } };
                const limit = Math.min(Math.max(1, Number(request.query.limit) || 10), 50);
                const { client, creds } = await this.client(ctx);
                const pipelines = (await client.recentPipelines(scope, limit)) ?? [];
                return {
                    type: 'json',
                    body: {
                        ok: true,
                        scope,
                        pipelines: pipelines.map((pipeline) => ({
                            id: pipeline.id,
                            status: pipeline.status,
                            ref: pipeline.ref ?? null,
                            sha: pipeline.sha ?? null,
                            url: pipeline.web_url ?? `${creds.baseUrl}/${scope}/-/pipelines/${pipeline.id}`,
                            createdAt: pipeline.created_at ?? null,
                            updatedAt: pipeline.updated_at ?? null,
                            duration: pipeline.duration ?? null,
                            author: pipeline.user?.username ?? null,
                        })),
                    },
                };
            }
            const jobsPath = /^pipelines\/(\d+)\/jobs$/.exec(request.path);
            if (request.method === 'GET' && jobsPath) {
                if (!scope) return { type: 'json', status: 400, body: { ok: false, message: 'A project is required (group/project)' } };
                const pipelineId = Number(jobsPath[1]);
                const { client, creds } = await this.client(ctx);
                const jobs = (await client.pipelineJobs(scope, pipelineId)) ?? [];
                return {
                    type: 'json',
                    body: {
                        ok: true,
                        pipelineId,
                        jobs: jobs.map((job) => ({
                            id: job.id ?? null,
                            name: job.name,
                            stage: job.stage ?? null,
                            status: job.status,
                            duration: job.duration ?? null,
                            startedAt: job.started_at ?? null,
                            finishedAt: job.finished_at ?? null,
                            url: job.web_url ?? null,
                            // The raw trace is the log; the job page is where the rest is.
                            logUrl: job.id ? `${creds.baseUrl}/${scope}/-/jobs/${job.id}/raw` : null,
                            failureReason: job.failure_reason ?? null,
                        })),
                    },
                };
            }
            return { type: 'json', status: 404, body: { ok: false, message: 'Not found' } };
        } catch (error) {
            if (error instanceof GitlabError) return { type: 'json', status: error.status >= 400 && error.status < 600 ? error.status : 400, body: { ok: false, message: error.message } };
            ctx.logger.warn(`GitLab route ${request.path} failed: ${error instanceof Error ? error.message : String(error)}`);
            return { type: 'json', status: 500, body: { ok: false, message: 'The GitLab request failed' } };
        }
    }

    // ------------------------------------------------------------------------------------- sign in (optional)
    readonly signIn = {
        authorizeUrl: async (ctx: PluginContext, input: { state: string; redirectUri: string }): Promise<string | null> => {
            const creds = await this.credentials(ctx);
            if (!creds?.oauthClientId) return null;
            const query = new URLSearchParams({ client_id: creds.oauthClientId, redirect_uri: input.redirectUri, response_type: 'code', scope: 'read_user', state: input.state });
            return `${creds.baseUrl}/oauth/authorize?${query}`;
        },
        identityFromCode: async (ctx: PluginContext, input: { code: string; redirectUri: string }) => {
            const creds = await this.credentials(ctx);
            if (!creds?.oauthClientId || !creds.oauthClientSecret) throw new GitlabError('Sign in with GitLab is not configured', 400);
            const response = await ctx.fetch(`${creds.baseUrl}/oauth/token`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ client_id: creds.oauthClientId, client_secret: creds.oauthClientSecret, code: input.code, grant_type: 'authorization_code', redirect_uri: input.redirectUri }),
                redirect: 'error',
            });
            const token = (await response.json().catch(() => ({}))) as { access_token?: string };
            if (!response.ok || !token.access_token) throw new GitlabError('GitLab refused the sign-in code', 400);
            // The person's own token is used once, to read who they are, and dropped.
            const profile = await ctx.fetch(`${creds.baseUrl}/api/v4/user`, { headers: { authorization: `Bearer ${token.access_token}`, accept: 'application/json' }, redirect: 'error' });
            if (!profile.ok) throw new GitlabError('GitLab refused to say who you are', 400);
            const me = (await profile.json()) as GitlabUser;
            return { id: me.id, login: me.username, name: me.name ?? null, avatarUrl: me.avatar_url ?? null };
        },
    };

    // -------------------------------------------------------------------------------------------- webhooks
    private async handleWebhook(ctx: PluginContext, delivery: WebhookDelivery) {
        const creds = await this.credentials(ctx);
        if (!creds) throw new WebhookAuthError('GitLab is not connected');
        // Verified BEFORE parsing anything.
        if (!deliveryAuthentic(creds.webhookSecret, delivery.headers)) throw new WebhookAuthError();
        let payload: Record<string, any>;
        try {
            payload = JSON.parse(delivery.rawBody);
        } catch {
            throw new WebhookFormatError('body is not valid JSON');
        }
        const bot = await this.getBot(ctx);
        // A webhook says who acted, not what they may do: ask GitLab for their role (a failed lookup means "no role").
        const path = payload.project?.path_with_namespace;
        const actorId = Number(payload.user?.id);
        const level = typeof path === 'string' && Number.isFinite(actorId) ? await new GitlabClient(creds, ctx.fetch).accessLevel(path, actorId).catch(() => 0) : 0;
        return parseGitlabWebhook({
            rawBody: delivery.rawBody,
            headers: delivery.headers,
            payload,
            bot: bot ? { username: bot.botLogin, id: Number(bot.assignee?.id) } : null,
            association: associationOf(level),
        });
    }

    // ---------------------------------------------------------------------------------------- directory
    private async listScopes(ctx: PluginContext) {
        const { client } = await this.client(ctx);
        return (await client.projects()).map((project) => ({
            id: project.path_with_namespace,
            label: project.path_with_namespace,
            kind: 'repository' as const,
            private: project.visibility !== 'public',
            url: project.web_url,
            defaultBranch: project.default_branch ?? null,
        }));
    }

    private async listPeople(ctx: PluginContext) {
        const { client } = await this.client(ctx);
        return (await client.users()).filter((user) => user.state === 'active' || !user.state).map((user) => ({ id: user.id, login: user.username, avatarUrl: user.avatar_url ?? null }));
    }

    private async verifyPerson(ctx: PluginContext, id: number | string) {
        const { client } = await this.client(ctx);
        const user = await client.userById(id);
        if (!user) throw new GitlabError('No GitLab account has that id', 404);
        return { id: user.id, login: user.username, avatarUrl: user.avatar_url ?? null };
    }

    private async listWorkItems(ctx: PluginContext, scope: string, kind: TargetType): Promise<WorkItem[]> {
        const { client } = await this.client(ctx);
        return (await client.items(scope, pathOf(kind))).map((item) => ({
            number: item.iid,
            title: item.title,
            url: item.web_url,
            author: item.author?.username ?? null,
            updatedAt: item.updated_at,
            kind,
            labels: item.labels ?? [],
            body: item.description ?? '',
        }));
    }

    private async ensureLabels(ctx: PluginContext, scope: string) {
        const { client } = await this.client(ctx);
        const bot = await this.getBot(ctx);
        if (!bot) return { created: [], existing: [] };
        const have = new Set((await client.labels(scope)).map((label) => label.name.toLowerCase()));
        const created: string[] = [];
        const existing: string[] = [];
        for (const [name, color] of [[bot.triggerLabel, '#1f75cb'], [bot.triageLabel, '#6f42c1']] as const) {
            if (have.has(name.toLowerCase())) existing.push(name);
            else {
                await client.createLabel(scope, name, color);
                created.push(name);
            }
        }
        return { created, existing };
    }

    // ------------------------------------------------------------------------------------------ work gateway
    private async getItem(scope: string, number: number, kind?: TargetType) {
        const { client } = await this.client();
        const item = await client.item(scope, pathOf(kind), number);
        if (!item) return null;
        const labels = item.labels ?? [];
        // A group is the namespace in front of the project's own name; epics exist on some GitLab tiers only.
        const group = scope.includes('/') ? scope.slice(0, scope.lastIndexOf('/')) : null;
        const epic = item.epic?.iid ? `&${item.epic.iid}` : null;
        const milestone = item.milestone?.title;
        return {
            title: item.title,
            body: item.description ?? '',
            labels,
            epic,
            context: {
                ...(group ? { group: [group] } : {}),
                project: [scope],
                ...(epic ? { epic: [epic] } : {}),
                ...(milestone ? { milestone: [milestone] } : {}),
                ...(labels.length ? { label: labels } : {}),
            },
        };
    }

    /** One note per marker, edited in place across retries; the marker is an HTML comment inside the note. */
    private async upsertComment(scope: string, number: number, marker: string, body: string, kind?: TargetType): Promise<number | null> {
        const { client } = await this.client();
        const path = pathOf(kind);
        const text = `${body}\n\n${marker}`;
        const existing = (await client.notes(scope, path, number)).find((note) => !note.system && note.body.includes(marker));
        if (existing) {
            const updated = await client.updateNote(scope, path, number, existing.id, text);
            if (updated) return existing.id;
        }
        return (await client.createNote(scope, path, number, text)).id;
    }

    private async react(scope: string, target: { issueNumber: number; commentId?: number }, reaction: string, kind?: TargetType): Promise<void> {
        const { client } = await this.client();
        // Best effort: a duplicate award (409/400) or a missing permission must never fail the job.
        await client.award(scope, pathOf(kind), target.issueNumber, REACTIONS[reaction] ?? 'eyes', target.commentId).catch(() => undefined);
    }

    // ------------------------------------------------------------------------------------------ code gateway
    private async access(repo: string, mode: 'read' | 'write') {
        const { client, creds } = await this.client();
        const project = await client.project(repo);
        if (!project) throw new GitlabError(`${repo} is not accessible to the bot on GitLab`, 404);
        // A GitLab token cannot be narrowed per request: `mode` is enforced by the controller (it only pushes validated changes).
        void mode;
        const auth = httpAuthEnv(creds.baseUrl, creds.token, 'oauth2');
        return { cloneUrl: `${creds.baseUrl}/${repo}.git`, gitEnv: auth.env, secrets: auth.secrets, defaultBranch: project.default_branch ?? null };
    }

    /** Reviews as merge request discussions anchored on the changed lines, plus a commit status other tools can require. */
    private reviewPublisher(): ReviewPublisher {
        return {
            diff: async (repo, number) => {
                const { client } = await this.client();
                const [item, diffs] = await Promise.all([client.item(repo, 'merge_requests', number), client.mergeRequestDiffs(repo, number)]);
                const patch = renderPatch(diffs);
                const limit = 200_000;
                return { baseSha: item?.diff_refs?.base_sha ?? null, headSha: item?.diff_refs?.head_sha ?? item?.sha ?? null, patch: patch.slice(0, limit), truncated: patch.length > limit };
            },
            publishReview: async (repo, input) => {
                const { client } = await this.client();
                const item = await client.item(repo, 'merge_requests', input.number);
                const refs = item?.diff_refs;
                let inline = 0;
                for (const finding of input.report.findings) {
                    if (!finding.line || !refs) continue;
                    const text = `${SEVERITY_ICON[finding.severity]} **${finding.title}**\n\n${finding.body}${finding.suggestion ? `\n\n\`\`\`suggestion:-0+0\n${finding.suggestion}\n\`\`\`` : ''}`;
                    try {
                        await client.createDiscussion(repo, input.number, text, { position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, new_path: finding.file, old_path: finding.file, new_line: finding.line });
                        inline += 1;
                    } catch {
                        // A line GitLab cannot anchor (not part of the diff) stays in the summary only.
                    }
                }
                const note = await client.createNote(repo, 'merge_requests', input.number, input.report.summary);
                return { url: item?.web_url ? `${item.web_url}#note_${note.id}` : null, inline };
            },
            setCheck: async (repo, input) => {
                const { client } = await this.client();
                const state = input.status === 'completed' ? (input.conclusion === 'failure' ? 'failed' : input.conclusion === 'cancelled' ? 'canceled' : 'success') : input.status === 'queued' ? 'pending' : 'running';
                await client.setStatus(repo, input.commitSha, { state, name: input.name, description: input.summary.slice(0, 140), ...(input.detailsUrl ? { target_url: input.detailsUrl } : {}) });
                // Statuses are keyed by name, so there is no id to remember.
                return null;
            },
        };
    }
}
