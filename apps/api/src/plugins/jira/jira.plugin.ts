import { createHmac } from 'crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
    SDK_VERSION,
    WebhookAuthError,
    WebhookFormatError,
    parseManifest,
    type BotIdentity,
    type ConfigField,
    type CredentialRotation,
    type ExistingBotConnector,
    type HostEvent,
    type HostStatus,
    type PlatformPlugin,
    type PlatformHealthReport,
    type PlatformPermissionRequest,
    type PlatformOperations,
    type PluginContext,
    type PluginHttpRequest,
    type PluginHttpResponse,
    type PlatformWebhookReplay,
    type WebhookDelivery,
    type WorkGateway,
    type WorkItem,
    type WorkSourceFacet,
} from '@agent-platform/plugin-sdk';
import { safeEqual } from '@/core/auth/token';
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { adfToText, markdownToAdf, markerParagraph, markerToken } from './adf';
import { JiraClient, JiraError, normaliseSite, pickIssueType, type JiraCredentials } from './jira.client';
import { jiraTicketAssets, syncMirroredTicketAssets, type TicketAssets } from './ticket-assets';
import { parseJiraWebhook, splitKey } from './webhook-parser';

const CREDENTIALS_KEY = 'credentials';
const DELIVERY_LOG_KEY = 'recent-webhook-deliveries';
/** ponytail: 20 recent raw bodies is enough to re-parse what went wrong; move to the core ledger if a longer window is needed. */
const DELIVERY_LOG_SIZE = 20;
const BOT_TTL_MS = 5 * 60 * 1000;
const ISSUE_FIELDS = ['summary', 'description', 'labels', 'reporter', 'updated', 'project'];

/** A route answer when the bot is not connected: the person is told what to do, not given a 500. */
const notConfigured = (): PluginHttpResponse => ({ type: 'json', status: 400, body: { ok: false, message: 'Jira is not connected: add the site, e-mail and API token on the Platforms page' } });

/** A delivery kept in the plugin store so it can be re-parsed after the fact (Jira keeps no log of its own). */
interface StoredWebhookDelivery {
    deliveryId: string;
    rawBody: string;
    event: string;
    action: string | null;
    deliveredAt: string;
    payloadSummary: string;
}

/** `Atlas Bot` -> `atlas-bot`: what people type after the `@` and the label that hands a ticket over. */
export function slugOf(displayName: string): string {
    const slug = displayName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 34);
    return slug.length >= 3 ? slug : 'jira-bot';
}

export function botFrom(me: { accountId: string; displayName: string; avatarUrls?: Record<string, string> }): BotIdentity {
    const slug = slugOf(me.displayName);
    return {
        name: me.displayName,
        slug,
        handle: `@${slug}`,
        mentionHandles: [`@${slug}`],
        triggerLabel: slug,
        triageLabel: `${slug}-review`,
        botLogin: me.accountId,
        avatarUrl: me.avatarUrls?.['48x48'] ?? '',
        ownerLogin: null,
        // Assigning a ticket to the bot's own account hands it over: there is no separate machine user to link.
        assignee: { login: me.displayName, id: me.accountId },
        speaksAs: 'app',
        speakerLogin: me.displayName,
    };
}

/** HMAC-SHA256 of the body, in the `sha256=<hex>` form Jira sends in `X-Hub-Signature`. */
export function signature(secret: string, rawBody: string): string {
    return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

/**
 * Whether a delivery is authentic: a valid `X-Hub-Signature` HMAC (when Jira signs), or the shared secret as the `token`
 * query parameter of the webhook URL (for Jira setups that cannot sign). Constant-time either way.
 */
export function deliveryAuthentic(secret: string, delivery: Pick<WebhookDelivery, 'headers' | 'rawBody' | 'query'>): boolean {
    if (!secret) return false;
    const header = delivery.headers['x-hub-signature'] ?? delivery.headers['x-hub-signature-256'];
    if (header && safeEqual(header.trim().toLowerCase(), signature(secret, delivery.rawBody))) return true;
    const token = delivery.query?.token;
    return Boolean(token && safeEqual(token, secret));
}

const issueNumberOf = (key: string): number => splitKey(key)?.number ?? 0;

/**
 * Jira (Cloud) as a platform plugin: a SOURCE OF WORK only. Tickets are where people ask for work and where the bot
 * answers; the code lives elsewhere, on whatever code platform a binding names. The bot is an ordinary Atlassian account
 * (a service user with an API token): it is mentioned, labelled or assigned like a teammate. Credentials are kept
 * encrypted in the plugin's own store; nothing is configured through environment variables.
 */
@Injectable()
export class JiraPlatformPlugin implements PlatformPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'jira',
        kind: 'platform',
        provides: ['work-source'],
        name: 'Jira',
        description: 'Tickets on Jira Cloud as a source of work: mention, label or assign the bot account and it works in the code repository you bind to the project.',
        version: '1.0.0',
        sdk: SDK_VERSION,
        homepage: 'https://www.atlassian.com/software/jira',
        config: [],
    });

    readonly workSource: WorkSourceFacet;
    /** Ticket actions Jira can do by hand: transitions and comments. */
    readonly operations: PlatformOperations;
    /** Attachments and external links, for the ticket-mirror sync. */
    readonly ticketAssets: TicketAssets = jiraTicketAssets(async () => (await this.client()).client);
    private readonly bots = new Map<string, { at: number; bot: BotIdentity }>();

    constructor(private readonly registry: PluginRegistry) {
        const gateway: WorkGateway = {
            upsertComment: (scope, number, marker, body) => this.upsertComment(scope, number, marker, body),
            react: async () => undefined, // Jira has no reactions
            createIssue: (scope, input) => this.createIssue(scope, input),
            getIssue: (scope, number) => this.getIssue(scope, number),
            itemStatus: async (scope, number) => {
                const { client } = await this.client();
                const issue = await client.getIssue(`${scope}-${number}`, ['status']);
                return (issue?.fields?.status as { name?: string } | undefined)?.name ?? null;
            },
            formatRef: (scope, number) => `${scope}-${number}`,
        };
        this.workSource = {
            gateway,
            dimensions: [
                { id: 'project', label: 'Project', hint: 'A Jira project, by its key.', example: 'PORTAL', rank: 20 },
                { id: 'board', label: 'Board', hint: 'A board of the ticket\'s project (Jira Software). Boards are those of the project, not necessarily the one the ticket sits on.', example: 'Portal board', rank: 30 },
                { id: 'epic', label: 'Epic', hint: 'Every ticket in an epic, by the epic\'s key.', example: 'PORTAL-12', rank: 50 },
                { id: 'sprint', label: 'Sprint', hint: 'A sprint the ticket is or was in (Jira Software).', example: 'Sprint 14', rank: 55 },
                { id: 'component', label: 'Component', hint: 'A component of the project.', example: 'Checkout', rank: 60 },
                { id: 'issue-type', label: 'Issue type', hint: 'Bug, Story, Task…', example: 'Bug', rank: 65 },
                { id: 'label', label: 'Label', hint: 'A label the ticket carries.', example: 'backend', rank: 70 },
            ],
            dimensionValues: async (ctx, dimension, scope) => {
                const { client } = await this.client(ctx);
                if (dimension === 'project') return (await client.projects()).map((project) => ({ value: project.key, label: `${project.name} (${project.key})` }));
                if (dimension === 'board') return (await client.allBoards(scope)).map((board) => ({ value: board.name }));
                if (dimension === 'epic') {
                    const where = scope ? `project = "${scope.replace(/"/g, '')}" AND ` : '';
                    return (await client.search(`${where}issuetype = Epic AND statusCategory != Done ORDER BY updated DESC`, ['summary'], 50)).map((epic) => ({ value: epic.key, label: `${epic.key} ${String(epic.fields.summary ?? '')}`.trim() }));
                }
                if (dimension === 'component' && scope) return (await client.components(scope)).map((value) => ({ value }));
                if (dimension === 'issue-type') return (await client.allIssueTypeNames()).map((value) => ({ value }));
                if (dimension === 'label') return (await client.labels()).map((value) => ({ value }));
                return [];
            },
            handleWebhook: (ctx, delivery) => this.handleWebhook(ctx, delivery),
            listScopes: (ctx) => this.listScopes(ctx),
            listPeople: (ctx) => this.listPeople(ctx),
            listWorkItems: (ctx, scope, kind) => this.listWorkItems(ctx, scope, kind),
            search: async (ctx, input) => {
                const { client, creds } = await this.client(ctx);
                const limit = Math.min(Math.max(1, input.limit ?? 10), 20);
                // The term is quoted and stripped of quotes/backslashes: a query never becomes JQL syntax.
                const term = input.query.trim().replace(/["\\]/g, ' ');
                const issues = await client.search(`text ~ "${term}" ORDER BY updated DESC`, ['summary', 'status', 'updated'], limit);
                return {
                    items: issues.slice(0, limit).map((issue) => {
                        const split = splitKey(issue.key);
                        return {
                            scope: split?.scope ?? '',
                            number: split?.number ?? 0,
                            title: String(issue.fields.summary ?? issue.key),
                            url: `${creds.siteUrl}/browse/${issue.key}`,
                            kind: 'issue' as const,
                            state: (issue.fields.status as { name?: string } | undefined)?.name ?? null,
                            updatedAt: (issue.fields.updated as string | undefined) ?? null,
                        };
                    }),
                    notes: [],
                };
            },
            listLabels: async (ctx) => (await this.client(ctx)).client.labels(),
            // Projects carry policy overlays. `id` is the project KEY, exactly like `listScopes`, so an overlay saved
            // for a ticket's project matches the scope people actually see.
            listProjects: (ctx) => this.listProjects(ctx),
            projectsOfItem: (ctx, scope, number) => this.projectsOfItem(ctx, scope, number),
        };
        this.operations = {
            // Jira has no Actions, deployments or releases: the overview is empty and says so.
            overview: async () => ({
                repository: '',
                actions: [],
                deployments: [],
                releases: [],
                security: { dependabot: null, codeScanning: null, secretScanning: null, notes: ['Jira has no workflow runs, deployments or releases.'], dependabotAlerts: [], codeScanningAlerts: [], secretScanningAlerts: [] },
            }),
            // Jira keeps no delivery log of its own: the plugin keeps the last few raw bodies, and re-parses one.
            replayWebhookDelivery: async (ctx, deliveryId) => this.replayDelivery(ctx, deliveryId),
            listTransitions: async (ctx, scope, number) => {
                const { client } = await this.client(ctx);
                return (await client.transitions(`${scope}-${number}`)).map((transition) => ({ id: transition.id, name: transition.name, to: transition.to?.name ?? null }));
            },
            transitionItem: async (ctx, scope, number, input) => {
                const { client } = await this.client(ctx);
                const key = `${scope}-${number}`;
                // The comment is posted first: a transition that fails leaves an honest note, never a silent move.
                if (input.comment?.trim()) await client.addComment(key, markdownToAdf(input.comment.trim()));
                await client.transition(key, input.transitionId);
            },
            addIssueComment: async (ctx, scope, number, body) => {
                const { client, creds } = await this.client(ctx);
                const id = await client.addComment(`${scope}-${number}`, markdownToAdf(body));
                return { url: `${creds.siteUrl}/browse/${scope}-${number}?focusedCommentId=${id}` };
            },
            // Jira is where the issue type and the priority actually exist, so the dashboard asks for them.
            createIssue: async (ctx, scope, input) => {
                const { client, creds } = await this.client(ctx);
                const types = await client.issueTypes(scope);
                const wanted = input.type?.trim().toLowerCase();
                const type = wanted ? types.find((entry) => entry.name.toLowerCase() === wanted && !entry.subtask) : pickIssueType(types);
                if (!type) throw new JiraError(`Project ${scope} has no issue type ${input.type ? `named “${input.type}”` : 'the bot can create'}`, 400);
                const created = await client.createIssue(scope, type.id, input.title.slice(0, 250), markdownToAdf(input.body), {
                    ...(input.priority ? { priority: input.priority } : {}),
                    ...(input.labels?.length ? { labels: input.labels } : {}),
                });
                return { number: issueNumberOf(created.key), url: `${creds.siteUrl}/browse/${created.key}` };
            },
        };
    }

    onModuleInit(): void {
        this.registry.register(this, 'builtin');
    }

    // --------------------------------------------------------------------------------------- credentials & client
    private async credentials(ctx: PluginContext): Promise<JiraCredentials | null> {
        return await ctx.store.get<JiraCredentials>(CREDENTIALS_KEY);
    }

    private async client(ctx?: PluginContext): Promise<{ client: JiraClient; creds: JiraCredentials; ctx: PluginContext }> {
        const context = ctx ?? (await this.registry.context(this.manifest.id));
        const creds = await this.credentials(context);
        if (!creds) throw new Error('Jira is not connected: add the site, e-mail and API token on the Bot page');
        return { client: new JiraClient(creds, context.fetch), creds, ctx: context };
    }

    // ------------------------------------------------------------------------------------------------ the bot
    async getBot(ctx: PluginContext): Promise<BotIdentity | null> {
        const creds = await this.credentials(ctx);
        if (!creds) return null;
        const cacheKey = `${creds.siteUrl}|${creds.email}`;
        const cached = this.bots.get(cacheKey);
        if (cached && Date.now() - cached.at < BOT_TTL_MS) return cached.bot;
        try {
            const bot = botFrom(await new JiraClient(creds, ctx.fetch).myself());
            this.bots.set(cacheKey, { at: Date.now(), bot });
            return bot;
        } catch (error) {
            ctx.logger.warn(`Could not read the Jira bot account: ${error instanceof Error ? error.message : error}`);
            return cached?.bot ?? null;
        }
    }

    async status(ctx: PluginContext): Promise<HostStatus> {
        const creds = await this.credentials(ctx);
        if (!creds) return { configured: false, bot: null, installUrl: null, installed: false, appUrl: null, installations: [], repositories: [], scopes: [] };
        const bot = await this.getBot(ctx);
        const warnings: string[] = [];
        if (!isPublicUrl(ctx.urls.publicApi)) {
            warnings.push(`Jira cannot reach this server (${ctx.urls.publicApi}). Mentions, labels and assignments are never delivered until PUBLIC_API_URL is a public https address; then register the webhook below on Jira.`);
        }
        if (!creds.webhookSecret) warnings.push('No webhook secret is stored: every delivery from Jira is refused.');
        let scopes: Awaited<ReturnType<JiraPlatformPlugin['listScopes']>> = [];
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
            appUrl: creds.siteUrl,
            setupUrl: null,
            warnings,
            // Jira has no signature on every plan: the secret travels in the address registered there.
            webhookHint: 'Append ?token=<your webhook secret> to this address when you register it in Jira.',
            installations: [{ id: 1, accountLogin: new URL(creds.siteUrl).host, accountType: 'Jira site', repositorySelection: null, suspended: false }],
            repositories: [],
            scopes,
        };
    }

    /** Auth and project permissions for the health card. */
    async health(ctx: PluginContext): Promise<PlatformHealthReport> {
        try {
            const { client } = await this.client(ctx);
            const me = await client.myself();
            const keys = ['BROWSE_PROJECTS', 'ADD_COMMENTS', 'CREATE_ISSUES', 'TRANSITION_ISSUES', 'EDIT_ISSUES'];
            const permissions = await client.permissions(keys).catch(() => null);
            const effects: Record<string, string> = {
                BROWSE_PROJECTS: 'read projects and tickets',
                ADD_COMMENTS: 'comment on a ticket',
                CREATE_ISSUES: 'create tickets and mirrored tickets',
                TRANSITION_ISSUES: 'move a ticket through its workflow',
                EDIT_ISSUES: 'edit a ticket',
            };
            const gaps = Object.entries(effects)
                .filter(([key]) => permissions && permissions[key] === false)
                .map(([key, effect]) => ({ permission: key, effect }));
            const granted = Object.entries(permissions ?? {})
                .filter(([, ok]) => ok)
                .map(([key]) => key);
            return {
                auth: { ok: true, message: `Signed in as ${me.displayName}` },
                permissions: { granted, gaps },
                notes: permissions ? [] : ['Jira did not report global permissions; project-level permissions may still be missing.'],
            };
        } catch (error) {
            return { auth: { ok: false, message: error instanceof Error ? error.message : String(error) }, permissions: { granted: [], gaps: [] }, notes: [] };
        }
    }

    async permissionRequest(ctx: PluginContext, scope?: string | null): Promise<PlatformPermissionRequest> {
        const report = await this.health(ctx);
        const { creds } = await this.client(ctx).catch(() => ({ creds: { siteUrl: 'https://your-company.atlassian.net' } as JiraCredentials }));
        const projectUrl = scope ? `${creds.siteUrl}/jira/software/projects/${encodeURIComponent(scope)}/settings/access` : `${creds.siteUrl}/secure/admin/globalpermissions`;
        return {
            scope: scope ?? null,
            granted: report.permissions.granted,
            gaps: report.permissions.gaps,
            steps: [
                { title: 'Check the bot account permissions', detail: 'Open the Jira permission helper for the bot account and the project.', url: projectUrl },
                {
                    title: 'Add the bot to the project role',
                    detail: scope
                        ? `In the ${scope} project, add the bot to a role with Browse Projects, Create Issues, Add Comments, Transition Issues and Edit Issues.`
                        : 'Add the bot to a project role with Browse Projects, Create Issues, Add Comments, Transition Issues and Edit Issues.',
                    url: projectUrl,
                },
                { title: 'Register the webhook', detail: 'Register this dashboard’s webhook address in Jira (System, Webhooks) with the secret token; without it the bot never hears about new tickets.', url: `${creds.siteUrl}/secure/admin/WebHookAdmin!default.jspa` },
            ],
            notes: report.notes,
        };
    }

    async sync(ctx: PluginContext) {
        const creds = await this.credentials(ctx);
        if (!creds) return { installations: 0, repositories: 0 };
        ctx.notify('directory');
        return { installations: 1, repositories: (await this.listScopes(ctx)).length };
    }

    /** Connecting is how a Jira bot is onboarded: the account already exists (a service user), the platform just uses it. */
    readonly connect: ExistingBotConnector = {
        fields: [
            { type: 'url', key: 'siteUrl', label: 'Jira site', required: true, help: 'For example https://your-company.atlassian.net' },
            { type: 'text', key: 'email', label: 'Bot account e-mail', required: true, help: 'The Atlassian account the bot acts as (a dedicated service user is best).' },
            { type: 'secret', key: 'apiToken', label: 'API token', required: true, help: 'Created at id.atlassian.com, Security, API tokens, for that account.' },
            { type: 'secret', key: 'webhookSecret', label: 'Webhook secret', required: true, generate: true, help: 'Press Generate, then copy it into the webhook address you register in Jira: it is not shown again after you connect.' },
        ] satisfies ConfigField[],
        groups: [
            {
                title: 'The bot\'s Jira account',
                description: 'The bot is an ordinary Atlassian account (a dedicated service user is best): its name is what people @mention. Create an API token for it at id.atlassian.com, under Security, API tokens.',
                keys: ['siteUrl', 'email', 'apiToken'],
            },
            {
                title: 'Authenticate Jira\'s webhook',
                description: 'A long random string that goes in the webhook address you register in Jira, and proves the requests come from Jira. Generate one here and copy it before connecting.',
                keys: ['webhookSecret'],
            },
        ],
        instructions: (ctx) => [
            'Create (or pick) an Atlassian account for the bot: its name is what people @mention. Give it access to the projects it should work in, with permission to browse, comment and create issues.',
            'As that account, create an API token at id.atlassian.com, Security, API tokens, and fill in the form below.',
            `In Jira, Settings, System, WebHooks, create a webhook with URL ${ctx.urls.publicApi}/webhooks/jira?token=<your webhook secret> (if your Jira has a Secret field, enter the same value there too).`,
            'Tick these events: Issue created, Issue updated, Comment created. Scope it with a JQL such as project in (PROJ) if you do not want every project.',
            'Then bind each Jira project to the code repository it should be solved in (Bindings), and enable it under Repositories.',
        ],
        submit: async (ctx, values) => {
            const siteUrl = normaliseSite(values.siteUrl ?? '');
            const credentials: JiraCredentials = { siteUrl, email: (values.email ?? '').trim(), apiToken: (values.apiToken ?? '').trim(), webhookSecret: (values.webhookSecret ?? '').trim() };
            if (!credentials.email || !credentials.apiToken) throw new JiraError('The e-mail and API token are required', 400);
            if (credentials.webhookSecret.length < 12) throw new JiraError('The webhook secret must be at least 12 characters (use a long random string)', 400);
            const client = new JiraClient(credentials, ctx.fetch);
            // Proven with Jira BEFORE anything is stored.
            const me = await client.myself();
            if (me.active === false) throw new JiraError('That Jira account is deactivated', 400);
            await ctx.store.set(CREDENTIALS_KEY, credentials, { encrypt: true });
            this.bots.clear();
            const warnings: string[] = [];
            const permissions = await client.permissions(['BROWSE_PROJECTS', 'ADD_COMMENTS', 'CREATE_ISSUES']).catch(() => null);
            if (permissions) {
                const labels: Record<string, string> = { BROWSE_PROJECTS: 'browse projects', ADD_COMMENTS: 'add comments', CREATE_ISSUES: 'create issues' };
                for (const [key, ok] of Object.entries(permissions)) if (!ok) warnings.push(`The bot account cannot ${labels[key]}: grant it that permission on the projects it should work in.`);
            }
            if (!isPublicUrl(ctx.urls.publicApi)) {
                warnings.push(`Jira cannot reach this server (${ctx.urls.publicApi}). Set PUBLIC_API_URL to a public https address, then register the webhook on Jira.`);
            }
            ctx.notify('bot');
            return { bot: botFrom(me), warnings };
        },
    };

    /** Replace the API token (revoked, expired, or leaked) without re-doing the whole connection. */
    readonly rotate: CredentialRotation = {
        fields: [
            { type: 'secret', key: 'apiToken', label: 'New API token', required: true, help: 'Created at id.atlassian.com, Security, API tokens, while signed in as the bot account.' },
            {
                type: 'secret',
                key: 'webhookSecret',
                label: 'New webhook secret (optional)',
                help: 'Leave it empty to keep the current one. If you change it here, update the token in the webhook URL registered in Jira too.',
            },
        ] satisfies ConfigField[],
        instructions: () => [
            'Sign in to Jira as the bot account and create a new API token at id.atlassian.com, Security, API tokens. That click cannot be done for you.',
            'Paste the token below. It is checked with Jira first; the token in use is only replaced when it works.',
            'Then revoke the old token on the same page, so a lost or leaked copy can no longer be used.',
        ],
        links: async () => [{ label: 'Atlassian API tokens', url: 'https://id.atlassian.com/manage-profile/security/api-tokens' }],
        submit: async (ctx, values) => {
            const current = await this.credentials(ctx);
            if (!current) throw new JiraError('Jira is not connected yet: connect the bot first', 400);
            const apiToken = (values.apiToken ?? '').trim();
            if (!apiToken) throw new JiraError('The new API token is required', 400);
            const webhookSecret = (values.webhookSecret ?? '').trim() || current.webhookSecret;
            if (webhookSecret.length < 12) throw new JiraError('The webhook secret must be at least 12 characters', 400);
            const credentials: JiraCredentials = { ...current, apiToken, webhookSecret };
            const client = new JiraClient(credentials, ctx.fetch);
            // Proven with Jira BEFORE the stored credentials change.
            const me = await client.myself();
            if (me.active === false) throw new JiraError('That Jira account is deactivated', 400);
            await ctx.store.set(CREDENTIALS_KEY, credentials, { encrypt: true });
            this.bots.clear();
            const warnings = webhookSecret === current.webhookSecret ? [] : [`The webhook secret changed: update the token in the webhook URL registered in Jira to ${webhookSecret}.`];
            ctx.notify('bot');
            return { bot: botFrom(me), warnings };
        },
    };

    async handleHttp(ctx: PluginContext, request: PluginHttpRequest): Promise<PluginHttpResponse> {
        // Plugin routes are public at the HTTP layer; everything below reads or writes the private Jira site.
        if (!request.principal) return { type: 'json', status: 401, body: { ok: false, message: 'Sign in to use Jira boards and sprints' } };
        const scope = (request.query.scope ?? '').trim();
        const number = Number(request.query.number);
        const board = Number(request.query.board);
        const sprint = Number(request.query.sprint);
        try {
            if (request.method === 'GET' && request.path === 'boards') {
                const creds = await this.credentials(ctx);
                if (!creds) return notConfigured();
                const { client } = await this.client(ctx);
                return { type: 'json', body: { ok: true, boards: await client.allBoards(scope || undefined) } };
            }
            if (request.method === 'GET' && request.path === 'sprints') {
                if (!Number.isInteger(board) || board <= 0) return { type: 'json', status: 400, body: { ok: false, message: 'A board id is required' } };
                const creds = await this.credentials(ctx);
                if (!creds) return notConfigured();
                const { client } = await this.client(ctx);
                return { type: 'json', body: { ok: true, board, sprints: await client.boardSprints(board) } };
            }
            if (request.method === 'POST' && request.path === 'sprints/move') {
                if (request.principal.role !== 'admin') return { type: 'json', status: 403, body: { ok: false, message: 'Only an administrator can move a ticket' } };
                if (!scope || !Number.isInteger(number) || number <= 0 || !Number.isInteger(sprint) || sprint <= 0) {
                    return { type: 'json', status: 400, body: { ok: false, message: 'scope, number and sprint are required' } };
                }
                const creds = await this.credentials(ctx);
                if (!creds) return notConfigured();
                const { client, creds: stored } = await this.client(ctx);
                await client.moveIssueToSprint(sprint, `${scope}-${number}`);
                return { type: 'json', body: { ok: true, scope, number, sprint, url: `${stored.siteUrl}/browse/${scope}-${number}` } };
            }
            if (request.path === 'ticket-sync' && (request.method === 'GET' || request.method === 'POST')) {
                if (!scope || !Number.isInteger(number) || number <= 0) return { type: 'json', status: 400, body: { ok: false, message: 'scope and number are required' } };
                const applying = request.method === 'POST';
                if (applying && request.principal.role !== 'admin') return { type: 'json', status: 403, body: { ok: false, message: 'Only an administrator can sync attachments' } };
                const report = await syncMirroredTicketAssets(this.registry, { platform: this.manifest.id, scope, number, dryRun: !applying });
                return { type: 'json', body: report };
            }
            return { type: 'json', status: 404, body: { ok: false, message: 'Not found' } };
        } catch (error) {
            if (error instanceof JiraError) return { type: 'json', status: error.status >= 400 && error.status < 600 ? error.status : 400, body: { ok: false, message: error.message } };
            ctx.logger.warn(`Jira route ${request.path} failed: ${error instanceof Error ? error.message : String(error)}`);
            return { type: 'json', status: 500, body: { ok: false, message: error instanceof Error ? error.message : 'The Jira request failed' } };
        }
    }

    // -------------------------------------------------------------------------------------------- webhooks
    private async handleWebhook(ctx: PluginContext, delivery: WebhookDelivery) {
        const creds = await this.credentials(ctx);
        if (!creds) throw new WebhookAuthError('Jira is not connected');
        // Verified BEFORE parsing anything.
        if (!deliveryAuthentic(creds.webhookSecret, delivery)) throw new WebhookAuthError();
        let payload: Record<string, unknown>;
        try {
            payload = JSON.parse(delivery.rawBody);
        } catch {
            throw new WebhookFormatError('body is not valid JSON');
        }
        const bot = await this.getBot(ctx);
        const botRef = bot ? { accountId: bot.botLogin, handle: bot.handle } : null;
        const events = parseJiraWebhook({ rawBody: delivery.rawBody, payload, bot: botRef, siteUrl: creds.siteUrl });
        // Kept so a delivery can be re-parsed later; Jira itself keeps no log. Best effort: never fail the delivery for it.
        await this.rememberDelivery(ctx, delivery.rawBody, payload, events).catch((error: unknown) => ctx.logger.warn(`Could not keep the Jira delivery for replay: ${error instanceof Error ? error.message : String(error)}`));
        return events;
    }

    /** Adds the raw body of one delivery, once per delivery id, to the bounded log. */
    private async rememberDelivery(ctx: PluginContext, rawBody: string, payload: Record<string, unknown>, events: HostEvent[]): Promise<void> {
        const ids = [...new Set(events.map((event) => event.deliveryId))];
        if (!ids.length) return;
        const issue = (payload.issue ?? {}) as { key?: string; fields?: { summary?: string; project?: { key?: string } } };
        const event = typeof payload.webhookEvent === 'string' ? payload.webhookEvent : events[0]!.type;
        const payloadSummary = [issue.key ?? issue.fields?.project?.key, issue.fields?.summary].filter(Boolean).join(' · ') || 'No human-readable summary in the payload';
        const deliveredAt = new Date().toISOString();
        const stored = (await ctx.store.get<StoredWebhookDelivery[]>(DELIVERY_LOG_KEY)) ?? [];
        const fresh = ids.map((deliveryId) => ({ deliveryId, rawBody, event, action: null, deliveredAt, payloadSummary }));
        const next = [...fresh, ...stored.filter((entry) => !ids.includes(entry.deliveryId))].slice(0, DELIVERY_LOG_SIZE);
        await ctx.store.set(DELIVERY_LOG_KEY, next);
    }

    /** Re-parses one kept delivery through the parser. Diagnostic only: the ledger still deduplicates by id. */
    private async replayDelivery(ctx: PluginContext, deliveryId: string): Promise<PlatformWebhookReplay> {
        const stored = ((await ctx.store.get<StoredWebhookDelivery[]>(DELIVERY_LOG_KEY)) ?? []).find((entry) => entry.deliveryId === deliveryId);
        if (!stored) throw new Error('This delivery is not kept for replay (only the most recent Jira deliveries are).');
        const creds = await this.credentials(ctx);
        const bot = await this.getBot(ctx);
        const payload = JSON.parse(stored.rawBody) as Record<string, any>;
        const events = parseJiraWebhook({
            rawBody: stored.rawBody,
            payload,
            bot: bot ? { accountId: bot.botLogin, handle: bot.handle } : null,
            siteUrl: creds?.siteUrl ?? '',
        });
        return {
            deliveryId,
            event: stored.event,
            action: stored.action,
            deliveredAt: stored.deliveredAt,
            payloadSummary: stored.payloadSummary,
            events: events.map(summarizeJiraEvent),
            notes: ['Re-parsed only: deliveries stay deduplicated by id, so no job is started.'],
        };
    }

    // ---------------------------------------------------------------------------------------- directory
    private async listScopes(ctx: PluginContext) {
        const { client, creds } = await this.client(ctx);
        return (await client.projects()).map((project) => ({
            id: project.key,
            label: `${project.name} (${project.key})`,
            kind: 'project' as const,
            url: `${creds.siteUrl}/browse/${project.key}`,
        }));
    }

    private async listPeople(ctx: PluginContext) {
        const { client } = await this.client(ctx);
        return (await client.users())
            .filter((user) => user.accountType === 'atlassian' && user.active !== false)
            .map((user) => ({ id: user.accountId, login: user.displayName, avatarUrl: user.avatarUrls?.['48x48'] ?? null }));
    }

    /** Projects as policy overlays see them. The id is the KEY (`PROJ`), the same value a ticket's scope carries. */
    private async listProjects(ctx: PluginContext) {
        const { client, creds } = await this.client(ctx);
        const owner = new URL(creds.siteUrl).host;
        return (await client.projects()).map((project) => ({
            id: project.key,
            title: `${project.name} (${project.key})`,
            url: `${creds.siteUrl}/browse/${project.key}`,
            owner,
        }));
    }

    /** The project a ticket belongs to: one entry, or none when the ticket cannot be read. Best effort, like GitHub's. */
    private async projectsOfItem(ctx: PluginContext, scope: string, number: number) {
        try {
            const { client, creds } = await this.client(ctx);
            const key = `${scope}-${number}`;
            const issue = await client.getIssue(key, ['project']);
            const project = issue?.fields?.project as { id?: string; key?: string; name?: string } | undefined;
            const projectKey = project?.key ?? scope;
            return [
                {
                    id: projectKey,
                    title: project?.name ? `${project.name} (${projectKey})` : projectKey,
                    url: `${creds.siteUrl}/browse/${projectKey}`,
                    owner: new URL(creds.siteUrl).host,
                },
            ];
        } catch {
            return [];
        }
    }

    private async listWorkItems(ctx: PluginContext, scope: string, kind: 'issue' | 'pull_request'): Promise<WorkItem[]> {
        // Jira has tickets, not pull requests.
        if (kind !== 'issue') return [];
        const { client, creds } = await this.client(ctx);
        const issues = await client.search(`project = "${scope.replace(/"/g, '')}" AND statusCategory != Done ORDER BY updated DESC`, ISSUE_FIELDS);
        return issues.map((issue) => ({
            number: issueNumberOf(issue.key),
            title: String(issue.fields.summary ?? issue.key),
            url: `${creds.siteUrl}/browse/${issue.key}`,
            author: issue.fields.reporter?.displayName ?? null,
            updatedAt: String(issue.fields.updated ?? ''),
            kind: 'issue' as const,
            labels: Array.isArray(issue.fields.labels) ? issue.fields.labels : [],
            body: adfToText(issue.fields.description),
        }));
    }

    // ------------------------------------------------------------------------------------------ gateway
    private async getIssue(scope: string, number: number) {
        const { client } = await this.client();
        const issue = await client.getIssue(`${scope}-${number}`, [...ISSUE_FIELDS, 'parent', 'components', 'issuetype']);
        if (!issue) return null;
        const parent = issue.fields.parent as { key?: string; fields?: { issuetype?: { name?: string } } } | undefined;
        // Boards are a nicety for scoped settings: a bot without Jira Software access simply has none.
        const boards = await client.boards(scope).then((list) => list.map((board) => board.name)).catch(() => []);
        const sprints = await client.sprintsOf(`${scope}-${number}`).catch(() => [] as string[]);
        const epic = parent?.key && /epic/i.test(parent.fields?.issuetype?.name ?? '') ? parent.key : null;
        const components = ((issue.fields.components as Array<{ name?: string }> | undefined) ?? []).map((component) => component.name).filter((name): name is string => Boolean(name));
        const issueType = (issue.fields.issuetype as { name?: string } | undefined)?.name;
        const labels = Array.isArray(issue.fields.labels) ? (issue.fields.labels as string[]) : [];
        return {
            epic,
            parent: parent?.key ?? null,
            boards,
            context: {
                project: [scope],
                ...(boards.length ? { board: boards } : {}),
                ...(epic ? { epic: [epic] } : {}),
                ...(sprints.length ? { sprint: sprints } : {}),
                ...(components.length ? { component: components } : {}),
                ...(issueType ? { 'issue-type': [issueType] } : {}),
                ...(labels.length ? { label: labels } : {}),
            },
            title: String(issue.fields.summary ?? ''),
            body: adfToText(issue.fields.description),
            labels: Array.isArray(issue.fields.labels) ? (issue.fields.labels as string[]) : [],
        };
    }

    /**
     * One comment per marker, edited in place across retries. The marker travels as a small monospace line; the comment id is
     * remembered in the plugin store, and a cache miss falls back to scanning the ticket's comments for the marker.
     */
    private async upsertComment(scope: string, number: number, marker: string, body: string): Promise<number | null> {
        const { client, ctx } = await this.client();
        const key = `${scope}-${number}`;
        const token = markerToken(marker);
        const doc = markdownToAdf(body);
        doc.content.push(markerParagraph(marker));
        const cacheKey = `comment:${key}:${token}`;
        const remember = async (id: string) => {
            await ctx.store.set(cacheKey, id);
            const numeric = Number(id);
            return Number.isFinite(numeric) ? numeric : null;
        };

        const known = await ctx.store.get<string>(cacheKey);
        if (known) {
            try {
                await client.updateComment(key, known, doc);
                return await remember(known);
            } catch (error) {
                // Deleted by a person: fall through and write a new one.
                if (!(error instanceof JiraError) || error.status !== 404) throw error;
            }
        }
        const existing = (await client.comments(key)).find((comment) => adfToText(comment.body).includes(token));
        if (existing) {
            await client.updateComment(key, existing.id, doc);
            return await remember(existing.id);
        }
        return await remember(await client.addComment(key, doc));
    }

    private async createIssue(scope: string, input: { title: string; body: string }) {
        const { client, creds } = await this.client();
        const type = pickIssueType(await client.issueTypes(scope));
        if (!type) throw new Error(`Project ${scope} has no ticket type the bot can create`);
        const created = await client.createIssue(scope, type.id, input.title.slice(0, 250), markdownToAdf(input.body));
        return { number: issueNumberOf(created.key), url: `${creds.siteUrl}/browse/${created.key}` };
    }
}

/** One line per parsed event, for the replay dialog. */
export function summarizeJiraEvent(event: HostEvent): { type: string; summary: string } {
    switch (event.type) {
        case 'work':
            return { type: 'work', summary: `${event.trigger.event}${event.trigger.action ? `.${event.trigger.action}` : ''} on ${event.work.scope}-${event.work.number}` };
        case 'ci_completed':
            return { type: 'ci_completed', summary: `${event.repository} ${event.branch}: ${event.conclusion}` };
        case 'directory-changed':
            return { type: 'directory-changed', summary: event.reason };
        default:
            return { type: 'ignored', summary: event.reason };
    }
}
