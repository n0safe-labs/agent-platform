import { BadRequestException, Controller, Get, Logger, Post, Query, Req, Res } from '@nestjs/common';
import { randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import { EnvService } from '@/config/env/env.module';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { isAllowedOrigin, safeReturnTo } from './auth-policy';
import { AuthService, SESSION_COOKIE } from './auth.service';
import { parseCookies } from './auth.middleware';
import { AllowViewerWrite, Public } from './decorators';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { currentPrincipal } from './principal';
import { RateLimiter } from './rate-limiter';
import { safeEqual } from './token';

const OAUTH_STATE_COOKIE = 'ap_oauth_state';
const OAUTH_RETURN_COOKIE = 'ap_oauth_return';
const OAUTH_PLATFORM_COOKIE = 'ap_oauth_platform';

/** Browser-facing authentication endpoints (redirect flows + session info). */
@Controller('auth')
export class AuthController {
    private readonly logger = new Logger(AuthController.name);
    private readonly callbackLimiter = new RateLimiter(30, 10 * 60 * 1000);

    constructor(
        private readonly auth: AuthService,
        private readonly registry: PluginRegistry,
        private readonly env: EnvService,
    ) {}

    private webUrl(): string {
        return this.env.get('WEB_URL').replace(/\/+$/, '');
    }

    private cookieOptions(maxAgeSeconds: number) {
        return { httpOnly: true, sameSite: 'lax' as const, secure: this.auth.secureCookies(), path: '/', maxAge: maxAgeSeconds * 1000 };
    }

    private redirectUri(): string {
        return this.auth.redirectUri();
    }

    /** Every platform people can sign in with right now: the dashboard offers one button each. */
    private async providers(): Promise<Array<{ id: string; name: string }>> {
        return (await this.auth.signInProviders()).map(({ plugin }) => ({ id: plugin.manifest.id, name: plugin.manifest.name }));
    }

    /** Who am I, and what should the dashboard show? Public: the dashboard needs it before sign-in. */
    @Public()
    @Get('status')
    async status(@Res({ passthrough: true }) response: Response) {
        response.setHeader('Cache-Control', 'no-store');
        const principal = currentPrincipal();
        const needsSetup = await this.auth.needsSetup();
        // The avatar belongs to whoever signed in: guessing one from the login is wrong on every platform but GitHub.
        const profile = principal?.userId ? await this.auth.profileOf(principal.userId) : null;
        return {
            authenticated: Boolean(principal),
            user: principal
                ? { login: principal.login, role: principal.role, kind: principal.kind, name: profile?.name ?? null, avatarUrl: profile?.avatarUrl ?? null }
                : null,
            needsSetup,
            /** Platforms people can sign in with (empty until one is connected). */
            providers: await this.providers(),
            /** Name of the first one, kept for older clients. */
            loginProvider: (await this.providers())[0]?.name ?? null,
            loginUrl: `${this.auth.authBaseUrl()}/auth/login`,
        };
    }

    /** A platform's sign-in page, or null when it has none (no bot registered / no sign-in set up). */
    private async authorizeUrl(platform: string, state: string): Promise<string | null> {
        try {
            const { plugin, ctx } = await this.registry.platform(platform);
            return (await plugin.signIn?.authorizeUrl(ctx, { state, redirectUri: this.redirectUri() })) ?? null;
        } catch {
            return null;
        }
    }

    @Public()
    @Get('login')
    async login(@Query('returnTo') returnTo: string | undefined, @Res() response: Response, @Query('platform') platform?: string) {
        const providers = await this.providers();
        // Only a platform that can sign people in right now may be asked for; with none named, the first one.
        const chosen = platform ? providers.find((provider) => provider.id === platform) : providers[0];
        const state = randomBytes(24).toString('base64url');
        const url = chosen ? await this.authorizeUrl(chosen.id, state) : null;
        if (!chosen || !url) return response.redirect(`${this.webUrl()}/?auth=no_app`);
        const options = this.cookieOptions(600);
        response.cookie(OAUTH_STATE_COOKIE, state, options);
        response.cookie(OAUTH_RETURN_COOKIE, safeReturnTo(returnTo), options);
        response.cookie(OAUTH_PLATFORM_COOKIE, chosen.id, options);
        return response.redirect(url);
    }

    /** Old spelling of `/auth/login` (kept: it is registered as a callback URL on existing Apps). */
    @Public()
    @Get('github/login')
    githubLogin(@Query('returnTo') returnTo: string | undefined, @Res() response: Response) {
        return this.login(returnTo, response, 'github');
    }

    @Public()
    @Get('callback')
    async callback(
        @Query('code') code: string | undefined,
        @Query('state') state: string | undefined,
        @Req() request: Request,
        @Res() response: Response,
    ) {
        const web = this.webUrl();
        const cookies = parseCookies(request.headers.cookie);
        const expected = cookies[OAUTH_STATE_COOKIE];
        const returnTo = safeReturnTo(cookies[OAUTH_RETURN_COOKIE]);
        // One-shot: clear regardless of outcome.
        response.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });
        response.clearCookie(OAUTH_RETURN_COOKIE, { path: '/' });
        const platform = cookies[OAUTH_PLATFORM_COOKIE];
        response.clearCookie(OAUTH_PLATFORM_COOKIE, { path: '/' });

        if (!this.callbackLimiter.attempt(request.ip ?? 'unknown')) return response.redirect(`${web}/?auth=error`);
        if (!code || !state || !expected || !safeEqual(state, expected)) {
            return response.redirect(`${web}/?auth=error&message=${encodeURIComponent('Invalid or expired sign-in attempt')}`);
        }
        let providerName = 'the platform';
        try {
            if (!platform) throw new Error('The sign-in did not start here');
            const { plugin, ctx } = await this.registry.platform(platform);
            providerName = plugin.manifest.name;
            if (!plugin.signIn) throw new Error(`${plugin.manifest.name} has no sign-in`);
            const identity = await plugin.signIn.identityFromCode(ctx, { code, redirectUri: this.redirectUri() });
            const result = await this.auth.signIn(identity, plugin.manifest.id);
            if (!result.ok) return response.redirect(`${web}/?auth=denied&reason=${result.reason}`);
            const session = await this.auth.startUserSession(result.user, request.headers['user-agent']);
            response.cookie(SESSION_COOKIE, session.token, this.cookieOptions(session.maxAgeSeconds));
            return response.redirect(`${web}${returnTo}`);
        } catch (error) {
            this.logger.warn(`Sign-in with ${providerName} failed: ${sanitizeError(error)}`);
            return response.redirect(`${web}/?auth=error&message=${encodeURIComponent(`Sign-in with ${providerName} failed`)}`);
        }
    }

    /** Old spelling of `/auth/callback` (registered on existing Apps). */
    @Public()
    @Get('github/callback')
    githubCallback(@Query('code') code: string | undefined, @Query('state') state: string | undefined, @Req() request: Request, @Res() response: Response) {
        return this.callback(code, state, request, response);
    }

    @AllowViewerWrite()
    @Post('logout')
    async logout(@Res({ passthrough: true }) response: Response) {
        await this.auth.endSession(currentPrincipal());
        response.clearCookie(SESSION_COOKIE, { path: '/' });
        return { ok: true };
    }

    /** First-run only: exchange the setup code (printed in the API log) for a session that can create the GitHub App. */
    @Public()
    @Post('setup')
    async setup(@Req() request: Request & { rawBody?: Buffer }, @Res({ passthrough: true }) response: Response) {
        if (!isAllowedOrigin(request.headers.origin, this.auth.allowedOrigins())) {
            throw new BadRequestException('Cross-origin request refused');
        }
        const code = (await readJsonBody(request)).code;
        if (typeof code !== 'string' || !code) throw new BadRequestException('code is required');
        const session = await this.auth.startSetupSession(code, request.ip ?? 'unknown', request.headers['user-agent']);
        response.cookie(SESSION_COOKIE, session.token, this.cookieOptions(session.maxAgeSeconds));
        return { ok: true };
    }
}

async function readJsonBody(request: Request & { rawBody?: Buffer }): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buffer.length;
        if (size > 4096) throw new BadRequestException('Body too large');
        chunks.push(buffer);
    }
    try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
        throw new BadRequestException('Body must be JSON');
    }
}
