import { Injectable } from '@nestjs/common';
import { Octokit } from '@octokit/rest';
import type { PluginContext } from '@agent-platform/plugin-sdk';
import { EnvService } from '@/config/env/env.module';
import { GithubOAuthService, type UserTokens } from './github-oauth.service';

const SPEAKER_KEY = 'speaker';
const TOKENS_KEY = 'speaker.tokens';
/** Refresh a little early so a request never starts with a token about to expire. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface Speaker {
    login: string;
    id: number;
    connectedAt: string;
}

/**
 * A real GitHub account that speaks as the bot: comments, reactions and pull requests go out under its
 * name, people tag it, and assigning work to it triggers the bot. The tokens are GitHub App user-to-server
 * tokens (they can only act where the App is installed), stored encrypted in the plugin store and refreshed
 * before they expire.
 */
@Injectable()
export class GithubSpeaker {
    private refreshing: Promise<UserTokens | null> | null = null;

    constructor(
        private readonly env: EnvService,
        private readonly oauth: GithubOAuthService,
    ) {}

    async get(ctx: PluginContext): Promise<Speaker | null> {
        return await ctx.store.get<Speaker>(SPEAKER_KEY);
    }

    async connect(ctx: PluginContext, input: { code: string; redirectUri: string }): Promise<Speaker> {
        const tokens = await this.oauth.exchange(input.code, input.redirectUri);
        const profile = await this.oauth.profile(tokens.accessToken);
        const speaker: Speaker = { login: profile.login, id: profile.id, connectedAt: new Date().toISOString() };
        await ctx.store.set(TOKENS_KEY, tokens, { encrypt: true });
        await ctx.store.set(SPEAKER_KEY, speaker);
        ctx.notify('bot');
        return speaker;
    }

    async disconnect(ctx: PluginContext): Promise<void> {
        await ctx.store.delete(TOKENS_KEY);
        await ctx.store.delete(SPEAKER_KEY);
        ctx.notify('bot');
    }

    /** A usable token, refreshed when needed. Null when no account is connected or it can no longer be refreshed. */
    async accessToken(ctx: PluginContext): Promise<string | null> {
        const tokens = await ctx.store.get<UserTokens>(TOKENS_KEY);
        if (!tokens) return null;
        if (!tokens.expiresAt || tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) return tokens.accessToken;
        if (!tokens.refreshToken) return null; // expired and not refreshable: the operator must reconnect
        // GitHub rotates refresh tokens (each works once), so concurrent refreshes must share one request.
        this.refreshing ??= this.doRefresh(ctx, tokens.refreshToken).finally(() => (this.refreshing = null));
        return (await this.refreshing)?.accessToken ?? null;
    }

    private async doRefresh(ctx: PluginContext, refreshToken: string): Promise<UserTokens | null> {
        try {
            const next = await this.oauth.refresh(refreshToken);
            await ctx.store.set(TOKENS_KEY, next, { encrypt: true });
            return next;
        } catch (error) {
            ctx.logger.warn(`Speaking account token could not be refreshed; reconnect it on the Bot page (${error instanceof Error ? error.message : error})`);
            ctx.notify('bot');
            return null;
        }
    }

    /** True while the connected account can still act. */
    async healthy(ctx: PluginContext): Promise<boolean> {
        return (await this.accessToken(ctx)) !== null;
    }

    /** An Octokit that acts AS the connected account, or null. */
    async octokit(ctx: PluginContext): Promise<Octokit | null> {
        const token = await this.accessToken(ctx);
        if (!token) return null;
        return new Octokit({ auth: token, baseUrl: this.env.get('GITHUB_API_BASE').replace(/\/+$/, ''), userAgent: 'agent-platform' });
    }
}
