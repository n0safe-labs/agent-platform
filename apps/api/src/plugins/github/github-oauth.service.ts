import { Injectable } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { decryptSecret } from '@/core/crypto/encryption';
import { GithubAppsRepository } from '@/plugins/github/github-apps.repository';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { HostIdentity } from '@agent-platform/plugin-sdk';

export interface UserTokens {
    accessToken: string;
    refreshToken?: string;
    /** Epoch ms; undefined = does not expire. */
    expiresAt?: number;
}

export class OAuthError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'OAuthError';
    }
}

/**
 * "Sign in with GitHub" through the platform's own GitHub App (user-to-server OAuth web flow).
 * The GitHub user token is used once to read the profile and is then discarded: it is never stored.
 */
@Injectable()
export class GithubOAuthService {
    /** Overridable in tests. */
    fetchImpl: typeof fetch = (...args) => fetch(...args);

    constructor(
        private readonly env: EnvService,
        private readonly apps: GithubAppsRepository,
    ) {}

    private webBase(): string {
        return this.env.get('GITHUB_WEB_URL').replace(/\/+$/, '');
    }

    private apiBase(): string {
        return this.env.get('GITHUB_API_BASE').replace(/\/+$/, '');
    }

    async authorizeUrl(state: string, redirectUri: string): Promise<string | null> {
        const app = await this.apps.findCurrent();
        if (!app?.clientId) return null;
        const url = new URL(`${this.webBase()}/login/oauth/authorize`);
        url.searchParams.set('client_id', app.clientId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('state', state);
        url.searchParams.set('allow_signup', 'false');
        return url.toString();
    }

    /** Exchange an authorization code for user tokens (sign-in uses them once; the speaking account keeps them). */
    async exchange(code: string, redirectUri: string): Promise<UserTokens> {
        const app = await this.apps.findCurrent();
        if (!app?.clientId || !app.clientSecretEnc) throw new OAuthError('The GitHub App has no OAuth credentials');
        return await this.tokenRequest({
            client_id: app.clientId,
            client_secret: decryptSecret(app.clientSecretEnc),
            code,
            redirect_uri: redirectUri,
        });
    }

    /** Refresh an expiring user token. */
    async refresh(refreshToken: string): Promise<UserTokens> {
        const app = await this.apps.findCurrent();
        if (!app?.clientId || !app.clientSecretEnc) throw new OAuthError('The GitHub App has no OAuth credentials');
        return await this.tokenRequest({
            client_id: app.clientId,
            client_secret: decryptSecret(app.clientSecretEnc),
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
        });
    }

    private async tokenRequest(body: Record<string, string>): Promise<UserTokens> {
        const response = await this.fetchImpl(`${this.webBase()}/login/oauth/access_token`, {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'agent-platform' },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new OAuthError(`GitHub token exchange failed (${response.status})`);
        const data = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
        if (!data.access_token) throw new OAuthError(sanitizeError(data.error_description ?? data.error ?? 'GitHub did not return a token'));
        return {
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
        };
    }

    async profile(accessToken: string): Promise<HostIdentity> {
        const userResponse = await this.fetchImpl(`${this.apiBase()}/user`, {
            headers: {
                accept: 'application/vnd.github+json',
                authorization: `Bearer ${accessToken}`,
                'user-agent': 'agent-platform',
                'x-github-api-version': '2022-11-28',
            },
        });
        if (!userResponse.ok) throw new OAuthError(`GitHub profile lookup failed (${userResponse.status})`);
        const user = (await userResponse.json()) as { id?: number; login?: string; name?: string | null; avatar_url?: string | null };
        if (typeof user.id !== 'number' || typeof user.login !== 'string') throw new OAuthError('GitHub returned an unexpected profile');
        return { id: user.id, login: user.login, name: user.name ?? null, avatarUrl: user.avatar_url ?? null };
    }

    /** Sign-in: the user token is used once to read the profile and is then discarded. */
    async identityFromCode(code: string, redirectUri: string): Promise<HostIdentity> {
        const tokens = await this.exchange(code, redirectUri);
        return await this.profile(tokens.accessToken);
    }
}
