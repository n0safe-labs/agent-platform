import { Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { createHmac, timingSafeEqual } from 'crypto';
import { App } from '@octokit/app';
import { Octokit } from '@octokit/rest';
import { EnvService } from '@/config/env/env.module';
import { decryptSecret, encryptSecret } from '@/core/crypto/encryption';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { botIdentity, validateBotName } from './bot';
import { appSettingsUrl, assessApp, buildAppManifest, installUrl, isPublicUrl, manifestActionUrl, parseAppRef, type AppManifest } from './manifest';
import {
    GithubAppsRepository,
    GithubInstallationsRepository,
    GithubRepositoriesRepository,
    type GithubApp,
} from './github-apps.repository';

export class GitHubUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'GitHubUnavailableError';
    }
}

export interface ManifestSetup {
    action: string;
    manifest: AppManifest;
    state: string;
}

/**
 * GitHub App integration via the Manifest flow.
 *
 * The dashboard opens a manifest URL; GitHub creates the app and redirects back
 * with a temporary code. `exchangeManifestCode` converts that code into app
 * credentials, which are stored AES-256-GCM encrypted. All repository/issue/PR
 * operations act through installation tokens obtained from the stored app.
 */
@Injectable()
export class GitHubAppService {
    private readonly logger = new Logger(GitHubAppService.name);
    private readonly pendingStates = new Map<string, { expiresAt: number; owner: string | null; features: string[] }>();

    constructor(
        private readonly env: EnvService,
        private readonly apps: GithubAppsRepository,
        private readonly installations: GithubInstallationsRepository,
        private readonly repositories: GithubRepositoriesRepository,
    ) {}
    buildManifestSetup(owner?: string | null, botName?: string, features: string[] = []): ManifestSetup {
        const state = randomUUID();
        const selected = [...new Set(features.filter((feature) => typeof feature === 'string' && feature.trim()).map((feature) => feature.trim()))];
        this.pendingStates.set(state, { expiresAt: Date.now() + 10 * 60 * 1000, owner: owner?.trim() || null, features: selected });
        const webUrl = this.env.get('WEB_URL');
        // Browser redirects (manifest + sign-in) go to the stable, browser-facing API URL; only the webhook
        // needs the PUBLIC (tunnel) URL because GitHub's servers deliver it.
        const authBase = this.authBaseUrl();
        const manifest = buildAppManifest({
            // The App name IS the bot's name: it becomes the @handle people tag. A generic fallback only
            // exists for callers that predate named bots.
            name: this.manifestName(botName, state),
            url: webUrl,
            // The plugin owns these routes (`/plugins/github/...`). Sign-in uses the platform-neutral callback.
            redirectUrl: `${authBase}/plugins/github/manifest/callback`,
            setupUrl: `${authBase}/plugins/github/installed`,
            // Both sign-in spellings are registered: `/auth/callback` is canonical, the old one is kept so an App
            // created by an earlier version keeps working until it is recreated.
            callbackUrls: [`${authBase}/auth/callback`, `${authBase}/auth/github/callback`, `${authBase}/plugins/github/speaker/callback`],
            webhookUrl: `${this.apiBaseUrl()}/webhooks/github`,
            features: selected,
        });
        return { action: manifestActionUrl(this.env.get('GITHUB_WEB_URL'), owner, state), manifest, state };
    }

    private manifestName(botName: string | undefined, state: string): string {
        if (botName === undefined) return `agent-platform-${state.slice(0, 6)}`;
        const check = validateBotName(botName);
        if (!check.ok) throw new Error(check.reason);
        return botName.trim();
    }

    /** Check and consume a manifest state, returning what the browser asked for. */
    takeState(state: string | undefined): { owner: string | null; features: string[] } | null {
        if (!state) return null;
        const pending = this.pendingStates.get(state);
        if (!pending || pending.expiresAt < Date.now()) return null;
        this.pendingStates.delete(state);
        return { owner: pending.owner, features: pending.features };
    }

    consumeState(state: string | undefined): boolean {
        return this.takeState(state) !== null;
    }

    /** Step 2: exchange the temporary code for the app's credentials and store them. */
    async exchangeManifestCode(code: string, features: string[] = []): Promise<GithubApp> {
        const base = this.env.get('GITHUB_API_BASE').replace(/\/+$/, '');
        const response = await fetch(`${base}/app-manifests/${encodeURIComponent(code)}/conversions`, {
            method: 'POST',
            headers: {
                accept: 'application/vnd.github+json',
                'user-agent': 'agent-platform',
                'x-github-api-version': '2022-11-28',
            },
        });
        if (!response.ok) {
            throw new GitHubUnavailableError(
                `GitHub manifest conversion failed (${response.status} ${sanitizeError(await response.text())})`,
            );
        }
        const data = (await response.json()) as Record<string, any>;
        const app = await this.apps.upsertBySlug({
            appId: String(data.id),
            slug: data.slug,
            name: data.name ?? data.slug,
            ownerLogin: data.owner?.login ?? null,
            ownerType: data.owner?.type ?? null,
            htmlUrl: data.html_url ?? null,
            clientId: data.client_id ?? null,
            privateKeyEnc: encryptSecret(String(data.pem)),
            webhookSecretEnc: encryptSecret(String(data.webhook_secret)),
            clientSecretEnc: data.client_secret ? encryptSecret(String(data.client_secret)) : null,
            permissions: (data.permissions as Record<string, string> | undefined) ?? null,
            events: Array.isArray(data.events) ? (data.events as string[]) : null,
            features: features.slice(0, 20),
        });
        this.logger.log(`GitHub App "${app.slug}" registered (id ${app.appId})`);
        return app;
    }

    /**
     * Use a GitHub App somebody already created. The App id and private key are proven with GitHub (`GET /app`) before
     * anything is stored, so a typo or a key from another App is refused with a clear reason. Returns what still needs
     * attention on the App (permissions, events, webhook) as plain sentences.
     */
    async connectExisting(input: { appId: string; privateKey: string; webhookSecret?: string; clientId?: string; clientSecret?: string }): Promise<{ app: GithubApp; warnings: string[] }> {
        const appId = input.appId.trim();
        const privateKey = this.normalisePrivateKey(input.privateKey);
        // No secret given: the platform makes one up and sets it on the App itself, so nobody has to know the old one.
        const supplied = input.webhookSecret?.trim() ?? '';
        const generated = !supplied;
        const webhookSecret = supplied || randomBytes(32).toString('hex');
        const clientId = input.clientId?.trim() || null;
        const clientSecret = input.clientSecret?.trim() || null;
        if (Boolean(clientId) !== Boolean(clientSecret)) throw new GitHubUnavailableError('Give both the client id and the client secret, or neither');

        const { client, data } = await this.verifyApp(appId, privateKey);

        const app = await this.apps.upsertBySlug({
            appId,
            slug: data.slug,
            name: data.name ?? data.slug,
            ownerLogin: data.owner?.login ?? null,
            ownerType: data.owner?.type ?? null,
            htmlUrl: data.html_url ?? null,
            clientId,
            privateKeyEnc: encryptSecret(privateKey),
            webhookSecretEnc: encryptSecret(webhookSecret),
            clientSecretEnc: clientSecret ? encryptSecret(clientSecret) : null,
            permissions: (data.permissions as Record<string, string> | undefined) ?? null,
            events: Array.isArray(data.events) ? (data.events as string[]) : null,
            features: [],
        });
        this.logger.log(`GitHub App "${app.slug}" connected (id ${app.appId})`);

        const warnings = assessApp({ permissions: data.permissions, events: data.events });
        const webhookUrl = `${this.apiBaseUrl()}/webhooks/github`;
        const canSync = this.canSyncWebhookUrl();
        // A generated secret must reach GitHub; a supplied one only needs pushing when the URL is being re-pointed too.
        if (generated || canSync) {
            try {
                // The fields go in `data`: a bare `url` option would replace the request address (Octokit treats it as the route's URL).
                await client.octokit.request('PATCH /app/hook/config', { data: { content_type: 'json', secret: webhookSecret, ...(canSync ? { url: webhookUrl } : {}) } });
            } catch (error) {
                if (generated) {
                    // The App may have no webhook at all. The secret is stored, so show it once: the operator sets the same value on GitHub.
                    warnings.push(`Could not set a webhook secret on the App (${sanitizeError(error)}). In the App's settings, set the webhook secret to this exact value: ${webhookSecret}`);
                } else {
                    warnings.push(`Could not point the App's webhook at ${webhookUrl} (${sanitizeError(error)}). Set it, with the same secret, in the App's settings.`);
                }
            }
        }
        if (!canSync) warnings.push(this.webhookWarning() ?? '');
        if (!clientId) warnings.push('No client id and secret were given, so “Sign in with GitHub” and speaking as an account will not work until you add them. GitHub has no way to create these for you: generate a client secret on the App\'s settings page.');
        return { app, warnings: warnings.filter(Boolean) };
    }

    /** The App's private key must be the whole .pem; pasted keys often arrive with literal "\n" sequences or stray spaces. */
    private normalisePrivateKey(raw: string): string {
        const privateKey = raw.replace(/\\n/g, '\n').trim();
        if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+-----END [A-Z ]*PRIVATE KEY-----/.test(privateKey)) {
            throw new GitHubUnavailableError('The private key must be the whole .pem file, from "-----BEGIN" to "-----END"');
        }
        return privateKey;
    }

    /** Proves an App id and private key with GitHub (`GET /app`). The App must be the one the id names. */
    private async verifyApp(appId: string, privateKey: string): Promise<{ client: App; data: Record<string, any> }> {
        if (!/^\d{1,12}$/.test(appId)) throw new GitHubUnavailableError('The App ID is the number shown at the top of the App\'s settings page');
        const baseUrl = this.env.get('GITHUB_API_BASE').replace(/\/+$/, '');
        const client = new App({ appId: Number(appId), privateKey, Octokit: Octokit.defaults({ baseUrl, userAgent: 'agent-platform' }) });
        let data: Record<string, any>;
        try {
            data = (await client.octokit.request('GET /app')).data as Record<string, any>;
        } catch (error) {
            const status = (error as { status?: number }).status;
            if (status === 401 || status === 403 || status === 404) {
                throw new GitHubUnavailableError('GitHub rejected this App ID and private key. Check that the key was generated for this App.');
            }
            throw new GitHubUnavailableError(`Could not reach GitHub to verify the App: ${sanitizeError(error)}`);
        }
        if (String(data.id) !== appId) throw new GitHubUnavailableError('GitHub answered with a different App than the ID you entered');
        return { client, data };
    }

    /**
     * Replace the private key of the App that is already connected (it was lost or leaked and a new one was generated on
     * GitHub). The new key is proven for THIS App before the old one is touched, so a wrong file changes nothing.
     */
    async replacePrivateKey(rawKey: string): Promise<{ app: GithubApp; warnings: string[] }> {
        const current = await this.requireApp();
        const privateKey = this.normalisePrivateKey(rawKey);
        const { data } = await this.verifyApp(current.appId, privateKey);
        const app = await this.apps.setPrivateKey(current.id, encryptSecret(privateKey));
        if (!app) throw new GitHubUnavailableError('The connected App disappeared while its key was being replaced');
        const refreshed = await this.apps.setAccess(app.id, (data.permissions as Record<string, string> | undefined) ?? null, Array.isArray(data.events) ? (data.events as string[]) : null);
        if (!refreshed) throw new GitHubUnavailableError('The connected App disappeared while its permissions were being refreshed');
        this.logger.log(`Private key of GitHub App "${app.slug}" replaced`);
        return { app: refreshed, warnings: assessApp({ permissions: data.permissions, events: data.events }) };
    }

    /**
     * What GitHub shows the PUBLIC about an App, from a name or a link. Private Apps (the default for Apps created here)
     * are invisible to lookups: that is reported as a result with advice, not as a failure.
     */
    async lookupApp(ref: string): Promise<{ found: boolean; slug: string; appId?: string; name?: string; ownerLogin?: string; settingsUrl: string }> {
        const slug = parseAppRef(ref);
        if (!slug) throw new GitHubUnavailableError('Enter the App\'s name, or the address of its GitHub page');
        const web = this.env.get('GITHUB_WEB_URL');
        const base = this.env.get('GITHUB_API_BASE').replace(/\/+$/, '');
        let response: Response;
        try {
            response = await fetch(`${base}/apps/${encodeURIComponent(slug)}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'agent-platform' }, signal: AbortSignal.timeout(8000) });
        } catch {
            throw new GitHubUnavailableError('Could not reach GitHub to look the App up');
        }
        if (response.status === 404) return { found: false, slug, settingsUrl: appSettingsUrl(web, slug, null) };
        if (!response.ok) throw new GitHubUnavailableError(`GitHub answered ${response.status} when looking the App up`);
        const data = (await response.json()) as Record<string, any>;
        return {
            found: true,
            slug,
            appId: data.id !== undefined ? String(data.id) : undefined,
            name: data.name ?? slug,
            ownerLogin: data.owner?.login,
            settingsUrl: appSettingsUrl(web, slug, data.owner),
        };
    }

    /** The platform's own web address (github.com or a GitHub Enterprise host). */
    githubWebUrl(): string {
        return this.env.get('GITHUB_WEB_URL');
    }

    /** Why GitHub cannot deliver events to this server, or null. */
    webhookWarning(): string | null {
        const url = this.apiBaseUrl();
        if (isPublicUrl(url)) return null;
        return `GitHub cannot reach this server (${url}). Mentions, labels, assignments and comments are never delivered until PUBLIC_API_URL is a public https address (a tunnel or a domain); then restart so the App's webhook is pointed at it.`;
    }

    async getApp(): Promise<GithubApp | null> {
        return await this.apps.findCurrent();
    }

    async getStatus() {
        const app = await this.getApp();
        const installations = await this.installations.list();
        const repositories = await this.repositories.list();
        return {
            configured: Boolean(app),
            app: app
                ? {
                      appId: app.appId,
                      slug: app.slug,
                      name: app.name,
                      ownerLogin: app.ownerLogin,
                      ownerType: app.ownerType,
                      settingsUrl: appSettingsUrl(this.env.get('GITHUB_WEB_URL'), app.slug, { login: app.ownerLogin ?? undefined, type: app.ownerType ?? undefined }),
                      handle: botIdentity(app).handle,
                      avatarUrl: botIdentity(app).avatarUrl,
                      htmlUrl: app.htmlUrl,
                      installUrl: installUrl(this.env.get('GITHUB_WEB_URL'), app.slug),
                      // Secrets are never returned; only presence is exposed.
                      hasPrivateKey: true,
                      hasWebhookSecret: true,
                      permissions: app.permissions ?? null,
                      events: app.events ?? null,
                      features: app.features ?? [],
                  }
                : null,
            installations: installations.map((installation) => ({
                installationId: installation.installationId,
                accountLogin: installation.accountLogin,
                accountType: installation.accountType,
                repositorySelection: installation.repositorySelection,
                suspended: installation.suspended,
            })),
            repositories: repositories.map((repository) => ({
                fullName: repository.fullName,
                private: repository.private,
                defaultBranch: repository.defaultBranch,
                installationId: repository.installationId,
            })),
        };
    }

    /** Re-read the App's permissions and events from GitHub after an operator changed them there. */
    async refreshAccess(): Promise<{ permissions: Record<string, string> | null; events: string[] | null } | null> {
        const current = await this.apps.findCurrent();
        if (!current) return null;
        const { data } = await this.verifyApp(current.appId, decryptSecret(current.privateKeyEnc));
        const permissions = (data.permissions as Record<string, string> | undefined) ?? null;
        const events = Array.isArray(data.events) ? (data.events as string[]) : null;
        await this.apps.setAccess(current.id, permissions, events);
        return { permissions, events };
    }

    /** Stable browser-facing API URL (registered on the App as redirect/callback). */
    private authBaseUrl(): string {
        const configured = this.env.get('AUTH_BASE_URL');
        return (configured || `http://localhost:${this.env.get('API_PORT')}`).replace(/\/+$/, '');
    }

    private apiBaseUrl(): string {
        const publicUrl = this.env.get('PUBLIC_API_URL');
        if (publicUrl) return publicUrl.replace(/\/+$/, '');
        return `http://localhost:${this.env.get('API_PORT')}`;
    }

    /** Whether the PUBLIC url is something GitHub's servers can reach (https). */
    canSyncWebhookUrl(): boolean {
        return this.env.get('PUBLIC_API_URL').startsWith('https://');
    }

    async syncWebhookUrl(): Promise<string> {
        const url = `${this.apiBaseUrl()}/webhooks/github`;
        const client = await this.appClient();
        // `secret` is omitted on purpose: GitHub keeps the existing one.
        // In `data`, not as options: `url` as an option would replace the request address and the call would leave GitHub's /app/hook/config.
        await client.octokit.request('PATCH /app/hook/config', { data: { url, content_type: 'json' } });
        this.logger.log(`GitHub App webhook URL set to ${url}`);
        return url;
    }

    /**
     * One of the App's own webhook deliveries, by its GUID. GitHub keeps them for 30 days; null when it no longer has it.
     * Used to re-parse a delivery the trigger policy ignored, without replaying it as a new event.
     */
    async webhookDelivery(guid: string): Promise<{ event: string; action: string | null; payload: Record<string, unknown>; deliveredAt: string } | null> {
        const client = await this.appClient();
        const wanted = guid.toLowerCase();
        for (let page = 1; page <= 5; page++) {
            const list = await client.octokit.request('GET /app/hook/deliveries', { per_page: 100, page });
            const rows = list.data as unknown as Array<{ id: number; guid: string }>;
            const found = rows.find((row) => row.guid?.toLowerCase() === wanted);
            if (found) {
                const detail = await client.octokit.request('GET /app/hook/deliveries/{delivery_id}', { delivery_id: found.id });
                const data = detail.data as unknown as {
                    event: string;
                    action?: string | null;
                    delivered_at: string;
                    request?: { payload?: Record<string, unknown> | null } | null;
                };
                return { event: data.event, action: data.action ?? null, payload: data.request?.payload ?? {}, deliveredAt: data.delivered_at };
            }
            if (rows.length < 100) break;
        }
        return null;
    }

    private async appClient(): Promise<App> {
        const app = await this.requireApp();
        // Honour GITHUB_API_BASE (GitHub Enterprise, or a test double) for every call the App makes.
        const baseUrl = this.env.get('GITHUB_API_BASE').replace(/\/+$/, '');
        return new App({
            appId: Number(app.appId),
            privateKey: decryptSecret(app.privateKeyEnc),
            Octokit: Octokit.defaults({ baseUrl, userAgent: 'agent-platform' }),
        });
    }

    private async requireApp(): Promise<GithubApp> {
        const app = await this.getApp();
        if (!app) {
            throw new GitHubUnavailableError('No GitHub App registered. Create one from the dashboard first.');
        }
        return app;
    }

    /** Pull installations and their repositories from GitHub into the database. */
    async syncInstallations(): Promise<{ installations: number; repositories: number }> {
        const app = await this.requireApp();
        const client = await this.appClient();
        let installationCount = 0;
        let repositoryCount = 0;

        for await (const { installation } of client.eachInstallation.iterator()) {
            const account = installation.account;
            await this.installations.upsert({
                appId: app.appId,
                installationId: installation.id,
                accountLogin: (account && 'login' in account ? account.login : 'unknown') as string,
                accountType: (account?.type as string | undefined) ?? null,
                repositorySelection: installation.repository_selection ?? null,
                suspended: false,
            });
            installationCount += 1;

            const octokit = await this.installationClient(installation.id);
            const repos: Array<{
                fullName: string;
                private?: boolean;
                defaultBranch?: string | null;
                permissions?: Record<string, boolean> | null;
            }> = [];
            for await (const page of octokit.paginate.iterator(octokit.rest.apps.listReposAccessibleToInstallation, {
                per_page: 100,
            })) {
                for (const item of page.data) {
                    repos.push({
                        fullName: item.full_name,
                        private: item.private,
                        defaultBranch: item.default_branch,
                        permissions: (item.permissions as Record<string, boolean> | undefined) ?? null,
                    });
                }
            }
            await this.repositories.replaceForInstallation(installation.id, repos);
            repositoryCount += repos.length;
        }

        return { installations: installationCount, repositories: repositoryCount };
    }

    /** Obtain a REST client scoped to one installation. */
    async installationClient(installationId: number): Promise<InstanceType<typeof Octokit>> {
        const client = await this.appClient();
        const octokit = await client.getInstallationOctokit(installationId);
        return octokit as unknown as InstanceType<typeof Octokit>;
    }

    /**
     * Mint a short-lived installation token restricted to the given repositories and
     * permissions (least privilege). Used for controller-side clone/push only.
     */
    async mintInstallationToken(
        installationId: number,
        repositoryNames: string[],
        permissions: Record<string, 'read' | 'write'>,
    ): Promise<string> {
        const client = await this.appClient();
        const response = await client.octokit.request('POST /app/installations/{installation_id}/access_tokens', {
            installation_id: installationId,
            repositories: repositoryNames,
            permissions: permissions as never,
        });
        return (response.data as { token: string }).token;
    }

    async findOpenPullRequest(
        installationId: number,
        repositoryFullName: string,
        head: string,
    ): Promise<{ number: number; url: string } | null> {
        const [owner, repo] = repositoryFullName.split('/');
        const octokit = await this.installationClient(installationId);
        const response = await octokit.rest.pulls.list({ owner, repo, state: 'open', head: `${owner}:${head}`, per_page: 5 });
        const found = response.data[0];
        return found ? { number: found.number, url: found.html_url } : null;
    }

    async getIssue(
        installationId: number,
        repositoryFullName: string,
        issueNumber: number,
    ): Promise<{ title: string; body: string } | null> {
        const [owner, repo] = repositoryFullName.split('/');
        const octokit = await this.installationClient(installationId);
        try {
            const response = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
            return { title: response.data.title, body: response.data.body ?? '' };
        } catch (error) {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
        }
    }

    /** Create or update the single comment containing `marker`. */
    async upsertComment(
        installationId: number,
        repositoryFullName: string,
        issueNumber: number,
        marker: string,
        body: string,
    ): Promise<void> {
        const [owner, repo] = repositoryFullName.split('/');
        const octokit = await this.installationClient(installationId);
        const payload = `${marker}\n${body}`;
        for await (const page of octokit.paginate.iterator(octokit.rest.issues.listComments, {
            owner,
            repo,
            issue_number: issueNumber,
            per_page: 100,
        })) {
            const existing = page.data.find((comment) => comment.body?.includes(marker));
            if (existing) {
                await octokit.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body: payload });
                return;
            }
        }
        await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body: payload });
    }

    async createIssue(
        installationId: number,
        repositoryFullName: string,
        title: string,
        body: string,
    ): Promise<{ number: number; url: string }> {
        const [owner, repo] = repositoryFullName.split('/');
        const octokit = await this.installationClient(installationId);
        const response = await octokit.rest.issues.create({ owner, repo, title, body });
        return { number: response.data.number, url: response.data.html_url };
    }

    async createPullRequest(
        installationId: number,
        repositoryFullName: string,
        input: { title: string; head: string; base: string; body?: string; draft?: boolean },
    ): Promise<{ number: number; url: string }> {
        const [owner, repo] = repositoryFullName.split('/');
        const octokit = await this.installationClient(installationId);
        const response = await octokit.rest.pulls.create({
            owner,
            repo,
            title: input.title,
            head: input.head,
            base: input.base,
            body: input.body,
            draft: input.draft,
        });
        return { number: response.data.number, url: response.data.html_url };
    }

    async commentOnIssue(installationId: number, repositoryFullName: string, issueNumber: number, body: string): Promise<void> {
        const [owner, repo] = repositoryFullName.split('/');
        const octokit = await this.installationClient(installationId);
        await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body });
    }

    async listOpenIssues(installationId: number, repositoryFullName: string, limit = 100) {
        const [owner, repo] = repositoryFullName.split('/');
        const octokit = await this.installationClient(installationId);
        const response = await octokit.rest.issues.listForRepo({ owner, repo, state: 'open', per_page: limit });
        return response.data
            .filter((issue) => !issue.pull_request)
            .map((issue) => ({ number: issue.number, title: issue.title, body: issue.body ?? '', state: issue.state }));
    }

    async listInstallations() {
        return await this.installations.list();
    }

    async listRepositories() {
        return await this.repositories.list();
    }

    /** Verify a webhook signature against the stored app secret (or the env fallback). */
    async verifyWebhookSignature(raw: string, signature: string): Promise<boolean> {
        const app = await this.getApp();
        const secret = app ? decryptSecret(app.webhookSecretEnc) : this.env.get('GITHUB_WEBHOOK_SECRET');
        if (!secret) return false;
        const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
        const a = Buffer.from(expected);
        const b = Buffer.from(signature);
        return a.length === b.length && timingSafeEqual(a, b);
    }
}
