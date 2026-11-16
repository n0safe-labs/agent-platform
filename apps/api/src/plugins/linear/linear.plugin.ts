import { createHmac } from 'crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
    SDK_VERSION,
    WebhookAuthError,
    WebhookFormatError,
    parseManifest,
    type BotIdentity,
    type ConfigField,
    type ExistingBotConnector,
    type HostStatus,
    type PlatformPlugin,
    type PlatformPermissionRequest,
    type PluginContext,
    type PluginHttpResponse,
    type WebhookDelivery,
    type WorkGateway,
    type WorkItem,
    type WorkScopeInfo,
    type WorkSourceFacet,
} from '@agent-platform/plugin-sdk';
import { safeEqual } from '@/core/auth/token';
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { LinearClient, LinearError, type LinearCredentials, type LinearViewer } from './linear.client';
import { parseLinearWebhook, splitIdentifier } from './webhook-parser';

const CREDENTIALS_KEY = 'credentials';
const BOT_TTL_MS = 5 * 60 * 1000;

/** `Ada Lovelace` -> `ada-lovelace`, used as the handle people @mention and as the trigger label. */
export function linearSlug(displayName: string): string {
    const slug = displayName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 34);
    return slug.length >= 3 ? slug : 'linear-bot';
}

export function botFrom(viewer: LinearViewer): BotIdentity {
    const slug = linearSlug(viewer.displayName || viewer.name);
    return {
        name: viewer.displayName || viewer.name,
        slug,
        handle: `@${slug}`,
        mentionHandles: [`@${slug}`],
        triggerLabel: slug,
        triageLabel: `${slug}-review`,
        botLogin: viewer.id,
        avatarUrl: viewer.avatarUrl ?? '',
        ownerLogin: null,
        assignee: { login: viewer.displayName || viewer.name, id: viewer.id },
        speaksAs: 'app',
        speakerLogin: viewer.displayName || viewer.name,
    };
}

/** `Linear-Signature` is a hex HMAC-SHA256 of the raw body. */
export function linearSignature(secret: string, rawBody: string): string {
    return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function linearDeliveryAuthentic(secret: string, delivery: Pick<WebhookDelivery, 'headers' | 'rawBody' | 'query'>): boolean {
    if (!secret) return false;
    const header = delivery.headers['linear-signature'];
    if (header && safeEqual(header.trim().toLowerCase(), linearSignature(secret, delivery.rawBody))) return true;
    // Linear's UI also lets the operator put a secret in the URL for setups that cannot set headers.
    return Boolean(delivery.query?.token && safeEqual(delivery.query.token, secret));
}

/**
 * Linear as a source of work: issues are where people ask, teams are the scope, comments and assignment are the
 * triggers. It is not a code host: the code lives on whichever platform a binding names. The credential is a personal
 * API key of a dedicated Linear account, kept encrypted in the plugin store.
 */
@Injectable()
export class LinearPlatformPlugin implements PlatformPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'linear',
        kind: 'platform',
        provides: ['work-source'],
        name: 'Linear',
        description: 'Issues on Linear as a source of work: mention, label or assign the bot account and it works in the code repository bound to the team.',
        version: '1.0.0',
        sdk: SDK_VERSION,
        homepage: 'https://linear.app',
        config: [],
    });

    readonly workSource: WorkSourceFacet;
    private readonly bots = new Map<string, { at: number; bot: BotIdentity }>();

    constructor(private readonly registry: PluginRegistry) {
        const gateway: WorkGateway = {
            upsertComment: (scope, number, marker, body) => this.upsertComment(scope, number, marker, body),
            react: async () => undefined,
            createIssue: (scope, input) => this.createIssue(scope, input),
            getIssue: (scope, number) => this.getIssue(scope, number),
            formatRef: (scope, number) => `${scope}-${number}`,
        };
        this.workSource = {
            gateway,
            dimensions: [
                { id: 'team', label: 'Team', hint: 'A Linear team, by its key.', example: 'ENG', rank: 20 },
                { id: 'label', label: 'Label', hint: 'A label the issue carries.', example: 'backend', rank: 70 },
            ],
            dimensionValues: async (ctx, dimension) => {
                const { client } = await this.client(ctx);
                if (dimension === 'team') return (await client.teams()).map((team) => ({ value: team.key, label: `${team.name} (${team.key})` }));
                if (dimension === 'label') return (await client.labels()).map((value) => ({ value }));
                return [];
            },
            handleWebhook: (ctx, delivery) => this.handleWebhook(ctx, delivery),
            listScopes: (ctx) => this.listScopes(ctx),
            listPeople: (ctx) => this.listPeople(ctx),
            listWorkItems: (ctx, scope) => this.listWorkItems(ctx, scope),
            search: async (ctx, input) => {
                const { client } = await this.client(ctx);
                const limit = Math.min(Math.max(1, input.limit ?? 10), 20);
                const hits = await client.searchIssues(input.query.trim(), limit);
                return {
                    items: hits.slice(0, limit).map((hit) => {
                        const split = splitIdentifier(hit.identifier);
                        return {
                            scope: split?.key ?? '',
                            number: split?.number ?? 0,
                            title: hit.title,
                            url: hit.url,
                            kind: 'issue' as const,
                            state: hit.state?.name ?? null,
                            updatedAt: hit.updatedAt ?? null,
                        };
                    }),
                    notes: [],
                };
            },
            listLabels: async (ctx) => (await this.client(ctx)).client.labels(),
        };
    }

    onModuleInit(): void {
        this.registry.register(this, 'builtin');
    }

    private async credentials(ctx: PluginContext): Promise<LinearCredentials | null> {
        return await ctx.store.get<LinearCredentials>(CREDENTIALS_KEY);
    }

    private async client(ctx?: PluginContext): Promise<{ client: LinearClient; creds: LinearCredentials; ctx: PluginContext }> {
        const context = ctx ?? (await this.registry.context(this.manifest.id));
        const creds = await this.credentials(context);
        if (!creds) throw new LinearError('Linear is not connected: add an API key on the Platforms page', 400);
        return { client: new LinearClient(creds.apiKey, context.fetch), creds, ctx: context };
    }

    async getBot(ctx: PluginContext): Promise<BotIdentity | null> {
        const creds = await this.credentials(ctx);
        if (!creds) return null;
        const cached = this.bots.get(creds.apiKey.slice(-6));
        if (cached && Date.now() - cached.at < BOT_TTL_MS) return cached.bot;
        try {
            const bot = botFrom(await new LinearClient(creds.apiKey, ctx.fetch).viewer());
            this.bots.set(creds.apiKey.slice(-6), { at: Date.now(), bot });
            return bot;
        } catch (error) {
            ctx.logger.warn(`Could not read the Linear bot account: ${error instanceof Error ? error.message : error}`);
            return cached?.bot ?? null;
        }
    }

    async status(ctx: PluginContext): Promise<HostStatus> {
        const creds = await this.credentials(ctx);
        if (!creds) return { configured: false, bot: null, installUrl: null, installed: false, appUrl: null, installations: [], repositories: [], scopes: [] };
        const bot = await this.getBot(ctx);
        const warnings: string[] = [];
        if (!isPublicUrl(ctx.urls.publicApi)) warnings.push(`Linear cannot reach this server (${ctx.urls.publicApi}). Set PUBLIC_API_URL to a public https address, then register the webhook.`);
        if (!creds.webhookSecret) warnings.push('No webhook secret is stored: every delivery from Linear is refused.');
        const scopes = await this.listScopes(ctx).catch((error) => {
            warnings.push(`Could not list teams: ${error instanceof Error ? error.message : error}`);
            return [] as WorkScopeInfo[];
        });
        return {
            configured: true,
            bot,
            installUrl: null,
            installed: scopes.length > 0,
            appUrl: 'https://linear.app',
            warnings,
            webhookHint: 'In Linear, Settings, API, Webhooks, create a webhook for Issues and Comments with this URL and the same signing secret.',
            installations: [],
            repositories: [],
            scopes,
        };
    }

    /** Linear API keys carry workspace-wide rights; the wizard says what the account still has to be allowed to do. */
    async permissionRequest(ctx: PluginContext, scope?: string | null): Promise<PlatformPermissionRequest> {
        try {
            const { client } = await this.client(ctx);
            const viewer = await client.viewer();
            return {
                scope: scope ?? null,
                granted: [`API key of ${viewer.displayName || viewer.name}`],
                gaps: [],
                steps: [
                    { title: 'Create or rotate the API key', detail: 'Linear, Settings, API: a personal API key with read and write access.', url: 'https://linear.app/settings/api' },
                    { title: 'Let the bot see the team', detail: scope ? `Make sure the bot’s account is a member of ${scope} and its issues.` : 'Make sure the bot’s account is a member of every team it should work on.', url: 'https://linear.app/settings/members' },
                    { title: 'Register the webhook', detail: 'Settings, API, Webhooks: Issues and Comments, with this dashboard’s address and the signing secret.', url: 'https://linear.app/settings/api' },
                ],
                notes: ['Linear API keys are workspace-scoped; the API does not report finer-grained scopes.'],
            };
        } catch (error) {
            return {
                scope: scope ?? null,
                granted: [],
                gaps: [{ permission: 'Linear API key', effect: 'the bot cannot read or write anything' }],
                steps: [{ title: 'Connect Linear', detail: 'Add a personal API key and a webhook secret on the Platforms page.', url: 'https://linear.app/settings/api' }],
                notes: [error instanceof Error ? error.message : String(error)],
            };
        }
    }

    async sync(ctx: PluginContext) {
        const creds = await this.credentials(ctx);
        if (!creds) return { installations: 0, repositories: 0 };
        ctx.notify('directory');
        return { installations: 0, repositories: (await this.listScopes(ctx)).length };
    }

    readonly connect: ExistingBotConnector = {
        fields: [
            { type: 'secret', key: 'apiKey', label: 'Personal API key', required: true, help: 'Created in Linear under Settings, API, Personal API keys, while signed in as the bot account.' },
            { type: 'secret', key: 'webhookSecret', label: 'Webhook signing secret', required: true, generate: true, help: 'Press Generate, then paste it in the Linear webhook. It is not shown again.' },
        ] satisfies ConfigField[],
        instructions: () => [
            'Create (or pick) a dedicated Linear account for the bot and give it access to the teams it should work in.',
            'As that account, open Settings, API, Personal API keys and create a key; paste it below.',
            'In Linear, Settings, API, Webhooks, add a webhook with the address shown on the Platforms page and the same signing secret; subscribe to Issues and Comments.',
            'Then bind each Linear team to the repository it should be solved in (Bindings).',
        ],
        submit: async (ctx, values) => {
            const apiKey = (values.apiKey ?? '').trim();
            const webhookSecret = (values.webhookSecret ?? '').trim();
            if (!apiKey) throw new LinearError('The API key is required', 400);
            if (webhookSecret.length < 12) throw new LinearError('The webhook secret must be at least 12 characters', 400);
            const viewer = await new LinearClient(apiKey, ctx.fetch).viewer();
            await ctx.store.set(CREDENTIALS_KEY, { apiKey, webhookSecret } satisfies LinearCredentials, { encrypt: true });
            this.bots.clear();
            const warnings: string[] = [];
            if (!isPublicUrl(ctx.urls.publicApi)) warnings.push(`Linear cannot reach this server (${ctx.urls.publicApi}). Set PUBLIC_API_URL to a public https address.`);
            ctx.notify('bot');
            return { bot: botFrom(viewer), warnings };
        },
    };

    async handleHttp(): Promise<PluginHttpResponse> {
        return { type: 'json', status: 404, body: { message: 'Not found' } };
    }

    private async handleWebhook(ctx: PluginContext, delivery: WebhookDelivery) {
        const creds = await this.credentials(ctx);
        if (!creds) throw new WebhookAuthError('Linear is not connected');
        if (!linearDeliveryAuthentic(creds.webhookSecret, delivery)) throw new WebhookAuthError();
        let payload: Record<string, unknown>;
        try {
            payload = JSON.parse(delivery.rawBody);
        } catch {
            throw new WebhookFormatError('body is not valid JSON');
        }
        const bot = await this.getBot(ctx);
        return parseLinearWebhook({ rawBody: delivery.rawBody, payload, bot: bot ? { id: bot.botLogin, name: bot.name, handle: bot.handle } : null });
    }

    private async listScopes(ctx: PluginContext): Promise<WorkScopeInfo[]> {
        const { client } = await this.client(ctx);
        return (await client.teams()).map((team) => ({ id: team.key, label: `${team.name} (${team.key})`, kind: 'project' as const, url: `https://linear.app/team/${team.key}` }));
    }

    private async listPeople(ctx: PluginContext) {
        const { client } = await this.client(ctx);
        return (await client.users()).map((user) => ({ id: user.id, login: user.displayName || user.name, avatarUrl: user.avatarUrl ?? null }));
    }

    private async listWorkItems(ctx: PluginContext, scope: string): Promise<WorkItem[]> {
        const { client } = await this.client(ctx);
        return (await client.issues(scope)).map((issue) => ({
            number: splitIdentifier(issue.identifier)?.number ?? 0,
            title: issue.title,
            url: issue.url,
            author: issue.creator?.name ?? null,
            updatedAt: issue.updatedAt,
            kind: 'issue' as const,
            labels: issue.labels?.nodes.map((label) => label.name) ?? [],
            body: issue.description ?? '',
        }));
    }

    private async getIssue(scope: string, number: number) {
        const { client } = await this.client();
        const issue = await client.issue(`${scope}-${number}`);
        if (!issue) return null;
        return {
            title: issue.title,
            body: issue.description ?? '',
            labels: issue.labels?.nodes.map((label) => label.name) ?? [],
            context: { team: [scope], ...(issue.state?.name ? { 'issue-state': [issue.state.name] } : {}) },
        };
    }

    /** One comment per marker: Linear has no update-by-marker, so an existing one is reported instead of duplicated. */
    private async upsertComment(scope: string, number: number, marker: string, body: string): Promise<number | null> {
        const { client } = await this.client();
        const identifier = `${scope}-${number}`;
        const existing = (await client.comments(identifier)).find((comment) => comment.body.includes(marker));
        if (existing) return null;
        const created = await client.createComment(identifier, `${body}\n\n<!-- ${marker} -->`);
        const numeric = Number(created.id);
        return Number.isFinite(numeric) ? numeric : null;
    }

    private async createIssue(scope: string, input: { title: string; body: string }) {
        const { client } = await this.client();
        const created = await client.createIssue(scope, input.title.slice(0, 250), input.body);
        const number = splitIdentifier(created.identifier)?.number ?? 0;
        return { number, url: created.url };
    }
}
