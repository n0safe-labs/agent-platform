import { BadRequestException, ConflictException, Injectable, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
    SDK_VERSION,
    WebhookAuthError,
    WebhookFormatError,
    parseManifest,
    type BotIdentity,
    type CodeHostFacet,
    type ConfigField,
    type CredentialRotation,
    type ExistingBotConnector,
    type HostEvent,
    type HostStatus,
    type PluginContext,
    type PluginHttpRequest,
    type PluginHttpResponse,
    type PlatformPlugin,
    type PlatformHealthReport,
    type PlatformPermissionRequest,
    type PlatformWorkSearchHit,
    type RegistrationStart,
    type WebhookDelivery,
    type WorkSourceFacet,
} from '@agent-platform/plugin-sdk';
import { botIdentity } from '@/plugins/github/bot';
import { BotService } from '@/plugins/github/bot.service';
import { GitHubAppService, GitHubUnavailableError } from '@/plugins/github/github-app.service';
import { GithubAppsRepository } from '@/plugins/github/github-apps.repository';
import { safeEqual } from '@/core/auth/token';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { GithubGateway } from './github.gateway';
import { GithubOperationsService } from './github-operations.service';
import { GithubOAuthService } from './github-oauth.service';
import { GithubSpeaker } from './github-speaker.service';
import { DEFAULT_APP_EVENTS, DEFAULT_APP_PERMISSIONS, appAccessFor, appSettingsUrl, assessApp } from './manifest';
import { parseGithubWebhook } from './webhook-parser';

const SPEAKER_STATE_COOKIE = 'gh_speaker_state';

/**
 * GitHub as a platform plugin: the first-party reference implementation of `PlatformPlugin`. It provides BOTH
 * capabilities from one GitHub App: a work source (issues, pull requests, comments, labels, Projects, webhooks) and a
 * code host (clone, push, pull requests). The two are separate facets, so GitHub issues can be solved in a repository on
 * another code host, and another platform's tickets can be solved in a GitHub repository.
 * Everything GitHub-specific (App registration, webhook signatures and payloads, OAuth, installation tokens, Projects)
 * lives behind this interface; the core never imports GitHub code.
 */
@Injectable()
export class GithubPlatformPlugin implements PlatformPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'github',
        kind: 'platform',
        provides: ['work-source', 'code-host'],
        name: 'GitHub',
        description: 'Issues, pull requests and repositories on github.com or GitHub Enterprise, through a GitHub App.',
        version: '2.0.0',
        sdk: SDK_VERSION,
        homepage: 'https://github.com',
        config: [],
    });

    /** Where requests come from: issues, pull requests, comments, labels, Projects. */
    readonly workSource: WorkSourceFacet;
    /** Where code lives: clone, push, pull requests. */
    readonly codeHost: CodeHostFacet;
    /** Actions, deployments, releases and security alerts, when the App has the permissions. */
    readonly operations: GithubOperationsService;

    constructor(
        private readonly registry: PluginRegistry,
        private readonly github: GitHubAppService,
        private readonly botService: BotService,
        private readonly apps: GithubAppsRepository,
        private readonly oauth: GithubOAuthService,
        private readonly speaker: GithubSpeaker,
        private readonly gateway: GithubGateway,
        operations: GithubOperationsService,
    ) {
        this.operations = operations;
        this.gateway.boardsOf = async (repository, number, kind) => (await this.botService.projectsOfItem(repository, number, kind)).map((project) => project.title);
        this.workSource = {
            gateway: this.gateway,
            dimensions: [
                { id: 'organization', label: 'Organization or user', hint: 'Every repository of one owner.', example: 'acme', rank: 10 },
                { id: 'project', label: 'Repository', hint: 'The repository the issue or pull request is on.', example: 'acme/portal', rank: 20 },
                { id: 'board', label: 'Projects board', hint: 'A GitHub Projects (v2) board the item is on. Needs the Projects permission.', example: 'Roadmap', rank: 30 },
                { id: 'milestone', label: 'Milestone', hint: 'The milestone the item belongs to.', example: 'v2.0', rank: 40 },
                { id: 'label', label: 'Label', hint: 'A label the item carries.', example: 'backend', rank: 70 },
            ],
            dimensionValues: async (_ctx, dimension, scope) => {
                if (dimension === 'organization') {
                    const status = await this.github.getStatus();
                    // Repositories imply their owner; installation accounts also count when no repository was selected yet.
                    const owners = [
                        ...status.repositories.map((repository) => repository.fullName.split('/')[0]),
                        ...status.installations.filter((installation) => installation.accountType === 'Organization').map((installation) => installation.accountLogin),
                    ];
                    return [...new Set(owners)].sort().map((value) => ({ value }));
                }
                if (dimension === 'project') return (await this.github.getStatus()).repositories.map((repository) => ({ value: repository.fullName }));
                if (dimension === 'board') return (await this.botService.listProjects()).map((project) => ({ value: project.title, label: `${project.title} (${project.owner})` }));
                if (dimension === 'label' && scope) return (await this.botService.listLabels(scope)).map((value) => ({ value }));
                return [];
            },
            handleWebhook: (ctx, delivery) => this.handleWebhook(ctx, delivery),
            listScopes: async () =>
                (await this.github.getStatus()).repositories.map((repository) => ({
                    id: repository.fullName,
                    label: repository.fullName,
                    kind: 'repository' as const,
                    private: repository.private,
                    defaultBranch: repository.defaultBranch,
                })),
            listPeople: () => this.botService.people(),
            verifyPerson: (_ctx, id) => this.botService.verifyPerson(Number(id)),
            listWorkItems: (_ctx, scope, kind) => this.botService.workItems(scope, kind),
            // Bounded on purpose: the search API is global to the installation and rate limited. Up to five repositories.
            search: async (_ctx, input) => {
                const query = input.query.trim();
                if (!query) return { items: [], notes: [] };
                const limit = Math.min(Math.max(1, input.limit ?? 10), 20);
                const raw = await this.github.getStatus();
                const repositories = raw.repositories.slice(0, 5);
                const notes = raw.repositories.length > repositories.length ? [`Searched the first ${repositories.length} of ${raw.repositories.length} repositories.`] : [];
                const items: PlatformWorkSearchHit[] = [];
                for (const repository of repositories) {
                    if (items.length >= limit) break;
                    try {
                        const octokit = await this.github.installationClient(repository.installationId);
                        const response = await octokit.rest.search.issuesAndPullRequests({
                            q: `${query.replace(/["\\]/g, ' ')} repo:${repository.fullName}`,
                            per_page: Math.min(limit, 10),
                            sort: 'updated',
                            order: 'desc',
                        });
                        for (const hit of response.data.items) {
                            items.push({
                                scope: repository.fullName,
                                number: hit.number,
                                title: hit.title,
                                url: hit.html_url,
                                kind: hit.pull_request ? 'pull_request' : 'issue',
                                state: hit.state ?? null,
                                updatedAt: hit.updated_at ?? null,
                            });
                        }
                    } catch (error) {
                        // A refused search (missing permission) or a paused installation: say so and try the next repository.
                        notes.push(`${repository.fullName}: ${error instanceof Error ? error.message : String(error)}`);
                    }
                }
                return { items: items.slice(0, limit), notes };
            },
            listLabels: (_ctx, scope) => this.botService.listLabels(scope),
            ensureLabels: (_ctx, scope) => this.botService.ensureLabels(scope),
            listProjects: () => this.botService.listProjects(),
            projectsOfItem: (_ctx, scope, number, kind) => this.botService.projectsOfItem(scope, number, kind),
        };
        this.codeHost = {
            gateway: this.gateway,
            listRepositories: async () =>
                (await this.github.getStatus()).repositories.map((repository) => ({
                    fullName: repository.fullName,
                    private: repository.private,
                    defaultBranch: repository.defaultBranch,
                })),
            listBranches: (_ctx, repositoryFullName) => this.botService.listBranches(repositoryFullName),
        };
    }

    onModuleInit(): void {
        const context = () => this.registry.context(this.manifest.id);
        this.gateway.context = context;
        this.botService.speaker = async () => {
            const speaker = await this.speaker.get(await context());
            return speaker ? { login: speaker.login, id: speaker.id } : null;
        };
        this.registry.register(this, 'builtin');
    }

    // ------------------------------------------------------------------ lifecycle
    /** A quick-tunnel hostname changes on every start: keep the registered App's webhook URL current. */
    async init(ctx: PluginContext): Promise<void> {
        if (!this.github.canSyncWebhookUrl()) return;
        try {
            if (!(await this.apps.findCurrent())) return;
            await this.github.syncWebhookUrl();
        } catch (error) {
            ctx.logger.warn(`Could not sync the GitHub App webhook URL: ${sanitizeError(error)}`);
        }
    }

    // ------------------------------------------------------------- bot & onboarding
    async getBot(ctx: PluginContext): Promise<BotIdentity | null> {
        const app = await this.apps.findCurrent();
        if (!app) return null;
        const speaker = await this.speaker.get(ctx);
        return botIdentity({ ...app, speaker: speaker ? { login: speaker.login, id: speaker.id } : null });
    }

    async status(ctx: PluginContext): Promise<HostStatus> {
        const [{ bot, installUrl, installed }, raw] = await Promise.all([this.botService.get(), this.github.getStatus()]);
        return {
            configured: raw.configured,
            bot,
            installUrl,
            installed,
            appUrl: raw.app?.htmlUrl ?? null,
            appSettingsUrl: raw.app?.settingsUrl ?? null,
            setupUrl: raw.app ? `${ctx.urls.api}/plugins/github/installed` : null,
            warnings: [
                this.github.webhookWarning(),
                ...(raw.app?.permissions ? assessApp({ permissions: raw.app.permissions, events: raw.app.events }, raw.app.features ?? []) : []),
            ].filter((warning): warning is string => Boolean(warning)),
            webhookHint: 'GitHub signs every delivery with the webhook secret, so no token is needed in the address.',
            appPermissions: raw.app?.permissions ?? null,
            appEvents: raw.app?.events ?? null,
            features: raw.app?.features ?? [],
            installations: raw.installations.map((installation) => ({
                id: installation.installationId,
                accountLogin: installation.accountLogin,
                accountType: installation.accountType,
                repositorySelection: installation.repositorySelection,
                suspended: installation.suspended,
            })),
            repositories: raw.repositories.map((repository) => ({
                fullName: repository.fullName,
                private: repository.private,
                defaultBranch: repository.defaultBranch,
                installationId: repository.installationId,
            })),
            scopes: raw.repositories.map((repository) => ({ id: repository.fullName, label: repository.fullName, kind: 'repository' as const, private: repository.private, defaultBranch: repository.defaultBranch })),
        };
    }

    async checkBotName(_ctx: PluginContext, name: string) {
        return await this.botService.checkName(name);
    }

    /** Auth and permissions for the health card: the App's grants, against what the platform needs. */
    async health(ctx: PluginContext): Promise<PlatformHealthReport> {
        const raw = await this.github.getStatus().catch(() => null);
        if (!raw?.configured) {
            return { auth: { ok: false, message: 'GitHub is not connected on this platform yet' }, permissions: { granted: [], gaps: [] }, notes: [] };
        }
        const botStatus = await this.botService.get().catch(() => null);
        const bot = botStatus?.bot ?? null;
        const permissions = raw.app?.permissions ?? {};
        const level = (key: string): string | undefined => permissions[key];
        const gaps: Array<{ permission: string; effect: string }> = [];
        for (const [key, effect, needed] of [
            ['contents', 'clone a repository and push a branch', 'write'],
            ['issues', 'comment, label, assign and close issues', 'write'],
            ['pull_requests', 'open, review and merge pull requests', 'write'],
            ['checks', 'report review results as a check', 'write'],
            ['actions', 're-run workflow runs', 'write'],
            ['workflows', 'dispatch a workflow by hand', 'write'],
        ] as const) {
            const have = level(key);
            if (have !== 'write' && have !== 'admin') gaps.push({ permission: `${key}: ${needed}`, effect });
        }
        const granted = Object.entries(permissions)
            .filter(([, value]) => Boolean(value))
            .map(([key, value]) => `${key}: ${value}`);
        return {
            auth: { ok: Boolean(bot), message: bot ? `Signed in as @${bot.botLogin}` : 'The App has no bot identity yet' },
            permissions: { granted, gaps },
            notes: raw.app ? [] : ['The App itself could not be read from GitHub; permissions are unknown.'],
        };
    }

    async permissionRequest(_ctx: PluginContext, scope?: string | null): Promise<PlatformPermissionRequest> {
        const raw = await this.github.getStatus().catch(() => null);
        if (!raw?.configured) {
            return {
                scope: scope ?? null,
                granted: [],
                gaps: [{ permission: 'GitHub App', effect: 'the bot cannot act at all until the App is connected' }],
                steps: [{ title: 'Connect the App', detail: 'Register or connect the GitHub App on the Platforms page.', url: null }],
                notes: ['GitHub is not connected on this platform yet.'],
            };
        }
        const access = appAccessFor(raw.app?.features ?? []);
        const rank: Record<string, number> = { read: 1, write: 2, admin: 3 };
        const gaps = Object.entries(access.permissions)
            .filter(([name, wanted]) => (rank[raw.app?.permissions?.[name] ?? ''] ?? 0) < (rank[wanted] ?? 0))
            .map(([name, wanted]) => ({ permission: `${name}: ${wanted}`, effect: `the App needs ${wanted} access for this` }));
        const granted = Object.entries(raw.app?.permissions ?? {})
            .filter(([, value]) => Boolean(value))
            .map(([key, value]) => `${key}: ${value}`);
        const settings = raw.app?.settingsUrl ?? 'https://github.com/settings/apps';
        const steps = [
            { title: 'Open the App permissions', detail: 'Open the App settings, then Permissions & events.', url: settings },
            {
                title: 'Grant the missing permissions',
                detail: gaps.length ? `Set ${gaps.map((gap) => gap.permission.split(':')[0]).join(', ')} to the level shown.` : 'Nothing is missing at the account level.',
                url: settings,
            },
            {
                title: 'Approve the change on the installation',
                detail: 'GitHub asks the owner to approve new permissions before the App can use them.',
                url: 'https://github.com/settings/installations',
            },
            ...(scope
                ? [
                      {
                          title: `Check ${scope}`,
                          detail: raw.repositories.some((repository) => repository.fullName === scope)
                              ? 'The App already sees this repository.'
                              : 'Add this repository to the App installation; without it nothing here can be read or written.',
                          url: settings,
                      },
                  ]
                : []),
        ];
        return { scope: scope ?? null, granted, gaps, steps, notes: raw.app ? [] : ['The App itself could not be read; permissions are unknown.'] };
    }

    async startRegistration(_ctx: PluginContext, input: { botName: string; owner?: string; features?: string[] }): Promise<RegistrationStart> {
        // The name is the bot's identity (its @handle): validate it and make sure GitHub has it free.
        const check = await this.botService.checkName(input.botName);
        if (!check.ok) throw new BadRequestException(check.reason);
        if (check.available === false) throw new ConflictException(check.reason);
        // `owner` selects an organization (or another user) in the manifest action URL; GitHub shows its own confirmation.
        const setup = this.github.buildManifestSetup(input.owner ?? null, input.botName, input.features ?? []);
        return { kind: 'form-post', action: setup.action, fields: { manifest: JSON.stringify(setup.manifest) }, state: setup.state };
    }

    /** Use a GitHub App that already exists (made by hand, or by another deployment) instead of creating one. */
    readonly connect: ExistingBotConnector = {
        fields: [
            { type: 'text', key: 'appId', label: 'App ID', required: true, help: 'The number at the top of the App\'s settings page.' },
            { type: 'secret', key: 'privateKey', label: 'Private key (.pem)', required: true, multiline: true, help: 'The whole .pem file, from the first line to the last.' },
            { type: 'secret', key: 'webhookSecret', label: 'Webhook secret (optional)', help: 'Leave it empty and the platform creates a new one and sets it on the App for you. Fill it in only if you want to keep the one already on the App.' },
            { type: 'text', key: 'clientId', label: 'Client ID (optional)', help: 'Needed for “Sign in with GitHub” and for speaking as an account.' },
            { type: 'secret', key: 'clientSecret', label: 'Client secret (optional)' },
        ] satisfies ConfigField[],
        groups: [
            {
                title: 'Pick the App',
                description: 'GitHub cannot list your Apps for us, so you choose it there: open your GitHub Apps (button below), pick the bot, then paste its name or address in the box, or type the App ID shown at the top of its settings page.',
                keys: ['appId'],
            },
            {
                title: 'Give it a private key',
                description: 'GitHub only creates a key from a click on the App\'s settings page (Private keys, then Generate a private key). That downloads a .pem file: drop it here. It is checked with GitHub before anything is stored.',
                keys: ['privateKey'],
            },
            {
                title: 'Extras',
                description: 'The webhook secret: leave it empty and the platform creates one and sets it on the App itself. The client ID and secret turn on “Sign in with GitHub”: generate a client secret on the same GitHub page.',
                keys: ['webhookSecret', 'clientId', 'clientSecret'],
                optional: true,
            },
        ],
        links: () => [{ label: 'Your GitHub Apps', url: `${this.github.githubWebUrl().replace(/\/+$/, '')}/settings/apps` }],
        lookup: async (_ctx, ref) => {
            let found;
            try {
                found = await this.github.lookupApp(ref);
            } catch (error) {
                if (error instanceof GitHubUnavailableError) throw new BadRequestException(error.message);
                throw error;
            }
            if (!found.found) {
                return {
                    values: {},
                    summary: 'GitHub does not show this App to the public (private Apps never are), so its App ID could not be filled in. Open its settings page, copy the App ID from the top, and generate a private key there.',
                    links: [{ label: 'Open its settings page', url: found.settingsUrl }],
                };
            }
            return {
                values: found.appId ? { appId: found.appId } : ({} as Record<string, string>),
                summary: `${found.name}${found.ownerLogin ? `, owned by ${found.ownerLogin}` : ''}${found.appId ? `, App ID ${found.appId}` : ''}.`,
                links: [{ label: 'Open its settings: generate the private key', url: found.settingsUrl }],
            };
        },
        instructions: (ctx) => {
            const permissions = Object.entries(DEFAULT_APP_PERMISSIONS).map(([name, level]) => `${name}: ${level}`).join(', ');
            return [
                'On GitHub open Settings, Developer settings, GitHub Apps, and pick your App.',
                `Webhook: tick Active, URL ${ctx.urls.publicApi}/webhooks/github, content type application/json. The secret can be anything: leave the secret field below empty and the platform sets a fresh one for you.`,
                `Repository permissions: ${permissions} (metadata: read, the others: read and write).`,
                `Subscribe to events: ${DEFAULT_APP_EVENTS.join(', ')}.`,
                `Setup URL ${ctx.urls.api}/plugins/github/installed with “Redirect on update” ticked, so people land back here after installing.`,
                `Callback URLs (only for sign-in): ${ctx.urls.api}/auth/github/callback and ${ctx.urls.api}/plugins/github/speaker/callback.`,
                'Generate a private key (GitHub offers no way to do that from here, so it is a click on the App\'s settings page that downloads a .pem file), then choose that file below. The key is checked with GitHub before anything is stored.',
            ];
        },
        submit: async (ctx, values) => {
            let warnings: string[];
            try {
                ({ warnings } = await this.github.connectExisting({
                    appId: values.appId ?? '',
                    privateKey: values.privateKey ?? '',
                    webhookSecret: values.webhookSecret ?? '',
                    clientId: values.clientId,
                    clientSecret: values.clientSecret,
                }));
            } catch (error) {
                if (error instanceof GitHubUnavailableError) throw new BadRequestException(error.message);
                throw error;
            }
            // Make the repositories it is already installed on visible right away; webhooks keep them current after.
            try {
                await this.sync(ctx);
            } catch (error) {
                ctx.logger.warn(`Sync after connecting failed: ${sanitizeError(error)}`);
            }
            ctx.notify('bot');
            const bot = await this.getBot(ctx);
            if (!bot) throw new BadRequestException('The App was stored but could not be read back');
            return { bot, warnings };
        },
    };

    /** Replace the private key of the connected App: generated on GitHub (no API for that), proven here, then swapped in. */
    readonly rotate: CredentialRotation = {
        fields: [
            { type: 'secret', key: 'privateKey', label: 'New private key (.pem)', required: true, multiline: true, help: 'The file GitHub downloads when you click "Generate a private key" on the App\'s settings page.' },
        ] satisfies ConfigField[],
        instructions: () => [
            'Open the App\'s settings page on GitHub (the link below) and, under "Private keys", click "Generate a private key". GitHub downloads a .pem file: that click cannot be done for you.',
            'Choose that file below. It is checked against this App first, and the key in use is only replaced when it passes: a wrong file changes nothing.',
            'Afterwards delete the old key on that same page, so a lost or leaked copy can no longer be used.',
        ],
        links: async () => {
            const app = await this.apps.findCurrent();
            if (!app) return [];
            const found = await this.github.lookupApp(app.slug).catch(() => null);
            return [{ label: 'Open the App\'s settings on GitHub', url: found?.settingsUrl ?? appSettingsUrl(this.github.githubWebUrl(), app.slug, null) }];
        },
        submit: async (ctx, values) => {
            let warnings: string[];
            try {
                ({ warnings } = await this.github.replacePrivateKey(values.privateKey ?? ''));
            } catch (error) {
                if (error instanceof GitHubUnavailableError) throw new BadRequestException(error.message);
                throw error;
            }
            // Proof that the new key really works for the installations: re-read them with it.
            try {
                await this.sync(ctx);
            } catch (error) {
                warnings.push(`The new key was saved, but reading the installations with it failed: ${sanitizeError(error)}`);
            }
            ctx.notify('bot');
            const bot = await this.getBot(ctx);
            if (!bot) throw new BadRequestException('The key was replaced but the App could not be read back');
            return { bot, warnings };
        },
    };

    async setAssignee(_ctx: PluginContext, personId: number | null): Promise<BotIdentity> {
        return await this.botService.setAssignee(personId);
    }

    // ------------------------------------------------------------------------ HTTP
    async handleHttp(ctx: PluginContext, request: PluginHttpRequest): Promise<PluginHttpResponse> {
        const web = ctx.urls.web;
        const isAdmin = request.principal?.role === 'admin';

        switch (`${request.method} ${request.path}`) {
            // GitHub redirects the browser here after the operator confirms the App on github.com.
            case 'GET manifest/callback': {
                if (!isAdmin) return { type: 'text', status: 403, body: 'Administrator session required to connect a GitHub App' };
                const { code, state } = request.query;
                if (!code || !state) return { type: 'text', status: 400, body: 'Missing code or state' };
                const pending = this.github.takeState(state);
                if (!pending) return { type: 'text', status: 400, body: 'Invalid or expired state' };
                try {
                    const app = await this.github.exchangeManifestCode(code, pending.features);
                    ctx.logger.info(`GitHub App "${app.slug}" connected`);
                    ctx.notify('bot');
                    return { type: 'redirect', location: `${web}/bot?github=connected`, registered: { ownerLogin: app.ownerLogin } };
                } catch (error) {
                    return { type: 'redirect', location: `${web}/bot?github=error&message=${encodeURIComponent(sanitizeError(error))}` };
                }
            }

            // The App's "Setup URL": GitHub sends people here after they install it, so they land back in the dashboard.
            case 'GET installed': {
                if (isAdmin) {
                    try {
                        await this.sync(ctx); // makes the new repositories visible immediately; webhooks keep them current after
                    } catch (error) {
                        ctx.logger.warn(`Post-install sync failed: ${sanitizeError(error)}`);
                    }
                }
                return { type: 'redirect', location: `${web}/bot?installed=1` };
            }

            case 'GET speaker/start': {
                if (!isAdmin || request.principal?.kind !== 'user') return { type: 'text', status: 403, body: 'Administrator session required' };
                const state = randomBytes(24).toString('base64url');
                const url = await this.oauth.authorizeUrl(state, `${ctx.urls.api}/plugins/github/speaker/callback`);
                if (!url) return { type: 'redirect', location: `${web}/bot?speaker=error&message=${encodeURIComponent('Create the bot first')}` };
                return { type: 'redirect', location: url, cookies: [{ name: SPEAKER_STATE_COOKIE, value: state, maxAgeSeconds: 600 }] };
            }

            case 'GET speaker/callback': {
                const expected = request.cookies[SPEAKER_STATE_COOKIE];
                const clear = [SPEAKER_STATE_COOKIE];
                const fail = (message: string): PluginHttpResponse => ({ type: 'redirect', location: `${web}/bot?speaker=error&message=${encodeURIComponent(message)}`, clearCookies: clear });
                if (!isAdmin || request.principal?.kind !== 'user') return fail('Administrator session required');
                if (!request.query.code || !request.query.state || !expected || !safeEqual(request.query.state, expected)) {
                    return fail('Invalid or expired attempt');
                }
                try {
                    await this.speaker.connect(ctx, { code: request.query.code, redirectUri: `${ctx.urls.api}/plugins/github/speaker/callback` });
                    return { type: 'redirect', location: `${web}/bot?speaker=connected`, clearCookies: clear };
                } catch (error) {
                    return fail(sanitizeError(error));
                }
            }

            default:
                return { type: 'json', status: 404, body: { message: 'Not found' } };
        }
    }

    // --------------------------------------------------------------------- webhooks
    async handleWebhook(ctx: PluginContext, delivery: WebhookDelivery): Promise<HostEvent[]> {
        const event = delivery.headers['x-github-event'];
        const deliveryId = delivery.headers['x-github-delivery'];
        const signature = delivery.headers['x-hub-signature-256'];
        if (!event || !deliveryId || !signature) throw new WebhookFormatError('missing x-github-event, x-github-delivery or x-hub-signature-256');

        // Verify BEFORE parsing anything.
        if (!(await this.github.verifyWebhookSignature(delivery.rawBody, signature))) throw new WebhookAuthError();

        let payload: Record<string, unknown>;
        try {
            payload = JSON.parse(delivery.rawBody);
        } catch {
            throw new WebhookFormatError('body is not valid JSON');
        }

        const bot = await this.getBot(ctx);
        const events = parseGithubWebhook({ event, deliveryId, payload, botLogins: bot ? [bot.botLogin, bot.speakerLogin] : [] });

        // Event driven: installing/removing the App or changing repository access refreshes our view now.
        if (events.some((entry) => entry.type === 'directory-changed')) {
            try {
                await this.sync(ctx);
            } catch (error) {
                ctx.logger.warn(`Directory refresh after ${event} failed: ${sanitizeError(error)}`);
            }
        }
        return events;
    }

    // -------------------------------------------------------------------- directory
    async sync(ctx: PluginContext) {
        // Refresh permissions/events too: an operator who added a capability on GitHub sees it after one click here.
        await Promise.resolve(this.github.refreshAccess?.()).catch((error) => ctx.logger.warn(`Could not read the App's permissions: ${sanitizeError(error)}`));
        const result = await this.github.syncInstallations();
        ctx.notify('directory');
        return result;
    }

    // ------------------------------------------------------------------- sign in
    readonly signIn = {
        authorizeUrl: async (_ctx: PluginContext, input: { state: string; redirectUri: string }) => await this.oauth.authorizeUrl(input.state, input.redirectUri),
        identityFromCode: async (_ctx: PluginContext, input: { code: string; redirectUri: string }) => await this.oauth.identityFromCode(input.code, input.redirectUri),
    };

    // ------------------------------------------------- an account speaking as the bot
    readonly speakingAccount = {
        authorizeUrl: async (_ctx: PluginContext, input: { state: string; redirectUri: string }) => await this.oauth.authorizeUrl(input.state, input.redirectUri),
        connect: async (ctx: PluginContext, input: { code: string; redirectUri: string }) => {
            const speaker = await this.speaker.connect(ctx, input);
            return { login: speaker.login, id: speaker.id };
        },
        disconnect: async (ctx: PluginContext) => await this.speaker.disconnect(ctx),
    };
}
