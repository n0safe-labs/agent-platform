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
    type ExistingBotConnector,
    type HostStatus,
    type PlatformPlugin,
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
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { BitbucketClient, BitbucketError, type BitbucketCredentials } from './bitbucket.client';
import { deliveryAuthentic, parseBitbucketWebhook } from './webhook-parser';

const CREDENTIALS_KEY = 'credentials';
const BOT_TTL_MS = 5 * 60 * 1000;
const SEVERITY_ICON: Record<ReviewFinding['severity'], string> = { critical: '🛑', major: '⚠️', minor: '💡', info: 'ℹ️' };

export function botFrom(user: { uuid: string; display_name: string; nickname?: string; links?: { avatar?: { href?: string } } }): BotIdentity {
    const slug = (user.nickname || user.display_name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 34);
    const handle = slug.length >= 3 ? slug : 'bitbucket-bot';
    return {
        name: user.display_name,
        slug: handle,
        handle: `@${handle}`,
        mentionHandles: [`@${handle}`],
        triggerLabel: handle,
        triageLabel: `${handle}-review`,
        botLogin: user.uuid,
        avatarUrl: user.links?.avatar?.href ?? '',
        ownerLogin: null,
        assignee: { login: user.display_name, id: user.uuid },
        speaksAs: 'app',
        speakerLogin: user.nickname ?? user.display_name,
    };
}

/**
 * Bitbucket Cloud as a platform: a code host (repositories, branches, pull requests, reviews) and, where the
 * workspace still uses them, issues as a source of work. Bitbucket cannot sign deliveries, so the webhook secret is
 * checked in the URL (constant time) and an HMAC is accepted when a proxy adds one.
 */
@Injectable()
export class BitbucketPlatformPlugin implements PlatformPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'bitbucket',
        kind: 'platform',
        provides: ['work-source', 'code-host'],
        name: 'Bitbucket',
        description: 'Repositories, branches and pull requests as a code host, and issues as a source of work: start a review job from a pull request or an issue.',
        version: '1.0.0',
        sdk: SDK_VERSION,
        homepage: 'https://bitbucket.org',
        config: [],
    });

    readonly workSource: WorkSourceFacet;
    readonly codeHost: CodeHostFacet;
    private readonly bots = new Map<string, { at: number; bot: BotIdentity }>();

    constructor(private readonly registry: PluginRegistry) {
        const work: WorkGateway = {
            upsertComment: (scope, number, marker, body, _hint, kind) =>
                this.upsertComment(scope, number, marker, body, kind === 'pull_request' ? 'pullrequests' : 'issues'),
            react: async () => undefined,
            createIssue: async (scope, input) => {
                const { client } = await this.client();
                const created = await client.createIssue(scope, input.title.slice(0, 250), input.body);
                return { number: created.id, url: created.links?.html?.href ?? `https://bitbucket.org/${scope}/issues/${created.id}` };
            },
            getIssue: (scope, number, _hint, kind) => this.getItem(scope, number, kind === 'pull_request' ? 'pullrequests' : 'issues'),
            formatRef: (scope, number) => `${scope}#${number}`,
        };
        this.workSource = {
            gateway: work,
            dimensions: [{ id: 'repository', label: 'Repository', hint: 'A Bitbucket repository, by workspace/name.', example: 'acme/portal', rank: 25 }],
            dimensionValues: async (ctx) =>
                (await this.listScopes(ctx)).map((scope) => ({ value: scope.id, label: scope.label })),
            handleWebhook: (ctx, delivery) => this.handleWebhook(ctx, delivery),
            listScopes: (ctx) => this.listScopes(ctx),
            listPeople: (ctx) => this.listPeople(ctx),
            listWorkItems: (ctx, scope, kind) => this.listWorkItems(ctx, scope, kind),
            // Bitbucket Cloud has no labels on issues or pull requests.
            listLabels: async () => [],
        };
        const code: CodeGateway = {
            access: (repo, mode) => this.access(repo, mode),
            changeRef: (number) => `refs/pull-requests/${number}/from`,
            findOpenPullRequest: async (repo, head) => {
                const { client } = await this.client();
                const found = (await client.openPullRequestFrom(repo, head))[0];
                return found ? { number: found.id, url: found.links?.html?.href ?? `https://bitbucket.org/${repo}/pull-requests/${found.id}` } : null;
            },
            createPullRequest: async (repo, input) => {
                const { client } = await this.client();
                const created = await client.createPullRequest(repo, { title: input.title, description: input.body, source: input.head, destination: input.base, draft: input.draft });
                return { number: created.id, url: created.links?.html?.href ?? `https://bitbucket.org/${repo}/pull-requests/${created.id}` };
            },
            review: this.reviewPublisher(),
        };
        this.codeHost = {
            gateway: code,
            listRepositories: async (ctx) =>
                (await (await this.client(ctx)).client.repositories()).map((repo) => ({ fullName: repo.full_name, private: repo.is_private !== false, defaultBranch: repo.mainbranch?.name ?? null })),
            listBranches: async (ctx, repo) => (await this.client(ctx)).client.branches(repo),
        };
    }

    onModuleInit(): void {
        this.registry.register(this, 'builtin');
    }

    private async credentials(ctx: PluginContext): Promise<BitbucketCredentials | null> {
        return await ctx.store.get<BitbucketCredentials>(CREDENTIALS_KEY);
    }

    private async client(ctx?: PluginContext): Promise<{ client: BitbucketClient; creds: BitbucketCredentials; ctx: PluginContext }> {
        const context = ctx ?? (await this.registry.context(this.manifest.id));
        const creds = await this.credentials(context);
        if (!creds) throw new BitbucketError('Bitbucket is not connected: add the workspace, e-mail and app password on the Platforms page', 400);
        return { client: new BitbucketClient(creds, context.fetch), creds, ctx: context };
    }

    async getBot(ctx: PluginContext): Promise<BotIdentity | null> {
        const creds = await this.credentials(ctx);
        if (!creds) return null;
        const cached = this.bots.get(creds.email);
        if (cached && Date.now() - cached.at < BOT_TTL_MS) return cached.bot;
        try {
            const bot = botFrom(await new BitbucketClient(creds, ctx.fetch).user());
            this.bots.set(creds.email, { at: Date.now(), bot });
            return bot;
        } catch (error) {
            ctx.logger.warn(`Could not read the Bitbucket bot account: ${error instanceof Error ? error.message : error}`);
            return cached?.bot ?? null;
        }
    }

    async status(ctx: PluginContext): Promise<HostStatus> {
        const creds = await this.credentials(ctx);
        if (!creds) return { configured: false, bot: null, installUrl: null, installed: false, appUrl: null, installations: [], repositories: [], scopes: [] };
        const bot = await this.getBot(ctx);
        const warnings: string[] = [];
        if (!isPublicUrl(ctx.urls.publicApi)) warnings.push(`Bitbucket cannot reach this server (${ctx.urls.publicApi}). Pull request events and issues never arrive until PUBLIC_API_URL is public, then register the webhook.`);
        if (!creds.webhookSecret) warnings.push('No webhook secret is stored: every delivery from Bitbucket is refused.');
        let repositories: Array<{ fullName: string; private: boolean; defaultBranch: string | null }> = [];
        try {
            repositories = await this.codeHost.listRepositories(ctx);
        } catch (error) {
            warnings.push(`Could not list repositories: ${error instanceof Error ? error.message : error}`);
        }
        return {
            configured: true,
            bot,
            installUrl: null,
            installed: repositories.length > 0,
            appUrl: `https://bitbucket.org/${creds.workspace}`,
            warnings,
            webhookHint: 'In the repository (or workspace), Settings, Webhooks, add this address with `?token=<your webhook secret>` and tick Pull request and Issue events.',
            installations: [{ id: 1, accountLogin: creds.workspace, accountType: 'Bitbucket workspace', repositorySelection: null, suspended: false }],
            repositories: repositories.map((repo) => ({ ...repo, installationId: 1 })),
            scopes: repositories.map((repo) => ({ id: repo.fullName, label: repo.fullName, kind: 'repository' as const, defaultBranch: repo.defaultBranch, url: `https://bitbucket.org/${repo.fullName}` })),
        };
    }

    async sync(ctx: PluginContext) {
        const creds = await this.credentials(ctx);
        if (!creds) return { installations: 0, repositories: 0 };
        ctx.notify('directory');
        return { installations: 1, repositories: (await this.codeHost.listRepositories(ctx)).length };
    }

    readonly connect: ExistingBotConnector = {
        fields: [
            { type: 'text', key: 'workspace', label: 'Workspace', required: true, help: 'The workspace slug, as in https://bitbucket.org/<workspace>.' },
            { type: 'text', key: 'email', label: 'Bot account e-mail', required: true, help: 'The Atlassian account that owns the app password (a dedicated account is best).' },
            { type: 'secret', key: 'apiToken', label: 'App password', required: true, help: 'Bitbucket, Personal settings, App passwords: grant repositories read/write, pull requests write and issues write.' },
            { type: 'secret', key: 'webhookSecret', label: 'Webhook secret', required: true, generate: true, help: 'Press Generate, then put it in the webhook URL as ?token=…' },
        ] satisfies ConfigField[],
        groups: [
            { title: 'The bot account', description: 'Bitbucket has no separate bot accounts: use a dedicated Atlassian account with an app password and add it to the workspace.', keys: ['workspace', 'email', 'apiToken'] },
            { title: 'Authenticate webhooks', description: 'Bitbucket Cloud does not sign deliveries, so the secret travels in the address you register.', keys: ['webhookSecret'] },
        ],
        instructions: (ctx) => [
            'Create (or pick) a dedicated Atlassian account for the bot and add it to the workspace with access to the repositories it should work in.',
            'As that account, create an app password under Personal settings, App passwords, with repositories read/write, pull requests write and issues write.',
            `In each repository, Settings, Webhooks, add ${ctx.urls.publicApi}/webhooks/bitbucket?token=<your webhook secret> and tick Pull request and Issue events.`,
            'Then bind each work scope to its repository (Bindings) when the work comes from another platform.',
        ],
        submit: async (ctx, values) => {
            const credentials: BitbucketCredentials = {
                workspace: (values.workspace ?? '').trim(),
                email: (values.email ?? '').trim(),
                apiToken: (values.apiToken ?? '').trim(),
                webhookSecret: (values.webhookSecret ?? '').trim(),
            };
            if (!/^[A-Za-z0-9_-]+$/.test(credentials.workspace)) throw new BitbucketError('The workspace slug is not valid', 400);
            if (!credentials.email || !credentials.apiToken) throw new BitbucketError('The e-mail and app password are required', 400);
            if (credentials.webhookSecret.length < 12) throw new BitbucketError('The webhook secret must be at least 12 characters', 400);
            const client = new BitbucketClient(credentials, ctx.fetch);
            // Proven with Bitbucket BEFORE anything is stored.
            const user = await client.user();
            await ctx.store.set(CREDENTIALS_KEY, credentials, { encrypt: true });
            this.bots.clear();
            const warnings: string[] = [];
            const repositories = await client.repositories().catch(() => null);
            if (repositories && !repositories.length) warnings.push('The bot account cannot see any repository in this workspace yet: add it to the repositories it should work in.');
            if (!isPublicUrl(ctx.urls.publicApi)) warnings.push(`Bitbucket cannot reach this server (${ctx.urls.publicApi}). Set PUBLIC_API_URL to a public https address.`);
            ctx.notify('bot');
            return { bot: botFrom(user), warnings };
        },
    };

    async handleHttp(ctx: PluginContext, request: PluginHttpRequest): Promise<PluginHttpResponse> {
        // Plugin routes are public at the HTTP layer; these read the private Bitbucket workspace.
        if (!request.principal) return { type: 'json', status: 401, body: { ok: false, message: 'Sign in to read Bitbucket pipelines' } };
        const scope = (request.query.scope ?? '').trim();
        try {
            if (request.method !== 'GET') return { type: 'json', status: 404, body: { ok: false, message: 'Not found' } };
            if (request.path === 'pipelines') {
                if (!scope) return { type: 'json', status: 400, body: { ok: false, message: 'A repository is required (workspace/name)' } };
                const limit = Math.min(Math.max(1, Number(request.query.limit) || 10), 50);
                const { client } = await this.client(ctx);
                const pipelines = await client.pipelines(scope, limit);
                return {
                    type: 'json',
                    body: {
                        ok: true,
                        scope,
                        pipelines: pipelines.map((pipeline) => ({
                            uuid: pipeline.uuid,
                            buildNumber: pipeline.build_number,
                            status: pipeline.state?.name ?? null,
                            result: pipeline.state?.result?.name ?? null,
                            ref: pipeline.target?.ref_name ?? null,
                            sha: pipeline.target?.commit?.hash ?? null,
                            createdAt: pipeline.created_on ?? null,
                            completedAt: pipeline.completed_on ?? null,
                            duration: pipeline.duration_in_seconds ?? null,
                            url: `https://bitbucket.org/${scope}/pipelines/results/${pipeline.build_number}`,
                        })),
                    },
                };
            }
            const stepsPath = /^pipelines\/([^/]+)\/steps$/.exec(request.path);
            if (stepsPath) {
                if (!scope) return { type: 'json', status: 400, body: { ok: false, message: 'A repository is required (workspace/name)' } };
                const { client } = await this.client(ctx);
                const steps = await client.pipelineSteps(scope, decodeURIComponent(stepsPath[1]));
                return {
                    type: 'json',
                    body: {
                        ok: true,
                        scope,
                        uuid: decodeURIComponent(stepsPath[1]),
                        steps: steps.map((step) => ({
                            uuid: step.uuid,
                            name: step.name ?? null,
                            status: step.state?.name ?? null,
                            result: step.state?.result?.name ?? null,
                            startedAt: step.started_on ?? null,
                            completedAt: step.completed_on ?? null,
                            duration: step.duration_in_seconds ?? null,
                        })),
                    },
                };
            }
            return { type: 'json', status: 404, body: { ok: false, message: 'Not found' } };
        } catch (error) {
            if (error instanceof BitbucketError) return { type: 'json', status: error.status >= 400 && error.status < 600 ? error.status : 400, body: { ok: false, message: error.message } };
            ctx.logger.warn(`Bitbucket route ${request.path} failed: ${error instanceof Error ? error.message : String(error)}`);
            return { type: 'json', status: 500, body: { ok: false, message: error instanceof Error ? error.message : 'The Bitbucket request failed' } };
        }
    }

    private async handleWebhook(ctx: PluginContext, delivery: WebhookDelivery) {
        const creds = await this.credentials(ctx);
        if (!creds) throw new WebhookAuthError('Bitbucket is not connected');
        if (!deliveryAuthentic(creds.webhookSecret, delivery)) throw new WebhookAuthError();
        let payload: Record<string, unknown>;
        try {
            payload = JSON.parse(delivery.rawBody);
        } catch {
            throw new WebhookFormatError('body is not valid JSON');
        }
        const bot = await this.getBot(ctx);
        return parseBitbucketWebhook({
            rawBody: delivery.rawBody,
            payload,
            eventKey: delivery.headers['x-event-key'] ?? '',
            headers: delivery.headers,
            bot: bot ? { uuid: bot.botLogin, name: bot.name } : null,
        });
    }

    private async listScopes(ctx: PluginContext) {
        return (await this.codeHost.listRepositories(ctx)).map((repo) => ({ id: repo.fullName, label: repo.fullName, kind: 'repository' as const, defaultBranch: repo.defaultBranch, url: `https://bitbucket.org/${repo.fullName}` }));
    }

    private async listPeople(ctx: PluginContext) {
        const { client } = await this.client(ctx);
        return (await client.members()).map((user) => ({
            id: user.account_id ?? user.uuid ?? '',
            login: user.display_name ?? user.nickname ?? 'member',
            avatarUrl: user.links?.avatar?.href ?? null,
        }));
    }

    private async listWorkItems(ctx: PluginContext, scope: string, kind: TargetType): Promise<WorkItem[]> {
        const { client } = await this.client(ctx);
        if (kind === 'pull_request') {
            return (await client.pullRequests(scope)).map((pr) => ({
                number: pr.id,
                title: pr.title,
                url: pr.links?.html?.href ?? `https://bitbucket.org/${scope}/pull-requests/${pr.id}`,
                author: pr.author?.display_name ?? null,
                updatedAt: pr.updated_on ?? '',
                kind: 'pull_request' as const,
                labels: [],
            }));
        }
        return (await client.issues(scope)).map((issue) => ({
            number: issue.id,
            title: issue.title,
            url: issue.links?.html?.href ?? `https://bitbucket.org/${scope}/issues/${issue.id}`,
            author: issue.reporter?.display_name ?? null,
            updatedAt: issue.updated_on ?? '',
            kind: 'issue' as const,
            labels: [],
            body: issue.content?.raw ?? '',
        }));
    }

    private async getItem(scope: string, number: number, kind: 'issues' | 'pullrequests') {
        const { client } = await this.client();
        if (kind === 'pullrequests') {
            const pr = await client.pullRequest(scope, number);
            return pr ? { title: pr.title, body: '', labels: [] } : null;
        }
        const issue = await client.issue(scope, number);
        return issue ? { title: issue.title, body: issue.content?.raw ?? '', labels: [] } : null;
    }

    private async upsertComment(scope: string, number: number, marker: string, body: string, kind: 'issues' | 'pullrequests') {
        const { client } = await this.client();
        return await client.upsertComment(scope, kind, number, marker, body);
    }

    private async access(repo: string, mode: 'read' | 'write') {
        const { client, creds } = await this.client();
        const found = await client.repository(repo);
        if (!found) throw new BitbucketError(`${repo} is not accessible to the bot on Bitbucket`, 404);
        void mode;
        const auth = httpAuthEnv('https://bitbucket.org', creds.apiToken, creds.email);
        return { cloneUrl: `https://bitbucket.org/${repo}.git`, gitEnv: auth.env, secrets: auth.secrets, defaultBranch: found.mainbranch?.name ?? null };
    }

    private reviewPublisher(): ReviewPublisher {
        return {
            diff: async (repo, number) => {
                const { client } = await this.client();
                const [pr, patch] = await Promise.all([client.pullRequest(repo, number), client.pullRequestDiff(repo, number)]);
                const limit = 200_000;
                return { baseSha: pr?.destination?.branch?.name ?? null, headSha: pr?.source?.branch?.name ?? null, patch: patch.slice(0, limit), truncated: patch.length > limit };
            },
            publishReview: async (repo, input) => {
                const { client } = await this.client();
                const findings = input.report.findings
                    .map((finding) => `${SEVERITY_ICON[finding.severity]} **${finding.title}** (${finding.file}${finding.line ? `:${finding.line}` : ''})\n\n${finding.body}${finding.suggestion ? `\n\n\`\`\`suggestion\n${finding.suggestion}\n\`\`\`` : ''}`)
                    .join('\n\n');
                const text = `${input.report.summary}${findings ? `\n\n---\n\n${findings}` : ''}`;
                const id = await client.upsertComment(repo, 'pullrequests', input.number, 'agent-review', text);
                const pr = await client.pullRequest(repo, input.number);
                const url = pr?.links?.html?.href ? `${pr.links.html.href}#comment-${id}` : null;
                return { url, inline: 0 };
            },
        };
    }
}
