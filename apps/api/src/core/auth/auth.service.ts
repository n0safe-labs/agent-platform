import { ForbiddenException, Injectable, Logger, NotFoundException, BadRequestException, type OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { EnvService } from '@/config/env/env.module';
import { allowedWebOrigins } from '@/config/env/web-origins';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import type { AgentAccessRequest, AgentApiToken, AgentUser } from '@/config/drizzle/schema';
import { decideSignIn } from './auth-policy';
import { AuthRepository } from './auth.repository';
import type { Principal, Role } from './principal';
import { RateLimiter } from './rate-limiter';
import { generateToken, hashToken, safeEqual, tokenPrefix } from './token';

export const SESSION_COOKIE = 'ap_session';
const SETUP_SESSION_MS = 60 * 60 * 1000;
const csv = (value: string) => value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);

export interface SignInIdentity {
    id: number;
    login: string;
    name?: string | null;
    avatarUrl?: string | null;
}

/** @deprecated the name the GitHub plugin used; the shape is platform-neutral. */
export type GithubIdentity = SignInIdentity;

export type SignInResult = { ok: true; user: AgentUser } | { ok: false; reason: 'disabled' | 'not-allowed' | 'github-id-mismatch' };

@Injectable()
export class AuthService implements OnApplicationBootstrap {
    private readonly logger = new Logger(AuthService.name);
    private setupCode: string | null = null;
    /** Brute-force budget for the first-run setup code. */
    private readonly setupLimiter = new RateLimiter(5, 10 * 60 * 1000);
    private readonly touched = new Map<string, number>();

    constructor(
        private readonly env: EnvService,
        private readonly repository: AuthRepository,
        private readonly registry: PluginRegistry,
        private readonly events: PlatformEventsService,
    ) {}

    async onApplicationBootstrap(): Promise<void> {
        await this.repository.deleteExpiredSessions().catch(() => undefined);
        if (await this.needsSetup()) {
            const configured = this.env.get('AUTH_SETUP_CODE');
            this.setupCode = configured || randomBytes(18).toString('base64url');
            // Printed once per boot, like other self-hosted tools. Anyone who can read the API log is already the operator.
            this.logger.warn(`FIRST-RUN SETUP: no platform can sign people in yet. Setup code: ${this.setupCode}`);
        }
    }

    // ---------------------------------------------------------------- state
    /** First run: no enabled platform can sign anyone in yet (none has a bot with a working sign-in page). */
    async needsSetup(): Promise<boolean> {
        return (await this.signInProviders()).length === 0;
    }

    /** The platforms people can sign in with right now (there is no primary one: any enabled platform that can). */
    async signInProviders() {
        return await this.registry.signInOptions(this.redirectUri());
    }

    redirectUri(): string {
        return `${this.authBaseUrl()}/auth/callback`;
    }

    private async botOf(platform: string) {
        try {
            const { plugin, ctx } = await this.registry.platform(platform);
            return await plugin.getBot(ctx);
        } catch {
            return null;
        }
    }

    /** Browser-facing API base (registered on the GitHub App). */
    authBaseUrl(): string {
        const configured = this.env.get('AUTH_BASE_URL');
        return (configured || `http://localhost:${this.env.get('API_PORT')}`).replace(/\/+$/, '');
    }

    secureCookies(): boolean {
        return this.authBaseUrl().startsWith('https://');
    }

    allowedOrigins(): string[] {
        return allowedWebOrigins({ webUrl: this.env.get('WEB_URL'), corsOrigins: this.env.get('API_CORS_ORIGINS'), localWebPort: this.env.get('LOCAL_WEB_PORT') });
    }

    // --------------------------------------------------------- authentication
    /** Resolve a request's credentials to a principal. Never throws on bad credentials. */
    async authenticate(input: { sessionToken?: string; bearer?: string }): Promise<Principal | null> {
        if (input.bearer) {
            const token = await this.repository.findTokenByHash(hashToken(input.bearer));
            if (token && !token.revokedAt && (!token.expiresAt || token.expiresAt > new Date())) {
                this.throttledTouch(`t:${token.id}`, () => this.repository.touchToken(token.id));
                return { kind: 'api-token', login: token.name, role: token.role, credentialId: token.id };
            }
            return null; // an invalid Bearer must not silently fall back to a cookie
        }
        if (!input.sessionToken) return null;

        const session = await this.repository.findSessionByHash(hashToken(input.sessionToken));
        if (!session || session.expiresAt <= new Date()) return null;
        this.throttledTouch(`s:${session.id}`, () => this.repository.touchSession(session.id));

        if (session.kind === 'setup') {
            // Setup sessions die the moment a GitHub App exists.
            if (!(await this.needsSetup())) {
                await this.repository.deleteSession(session.id);
                return null;
            }
            return { kind: 'setup', login: 'setup', role: 'admin', credentialId: session.id };
        }
        if (!session.userId) return null;
        const user = await this.repository.findUserById(session.userId);
        if (!user || user.disabled) return null;
        return { kind: 'user', login: user.login, role: user.role, userId: user.id, credentialId: session.id };
    }

    private throttledTouch(key: string, run: () => Promise<void>): void {
        const now = Date.now();
        if ((this.touched.get(key) ?? 0) > now - 60_000) return;
        this.touched.set(key, now);
        if (this.touched.size > 5000) this.touched.clear();
        void run().catch(() => undefined);
    }

    // ----------------------------------------------------------------- sessions
    async startUserSession(user: AgentUser, userAgent?: string): Promise<{ token: string; maxAgeSeconds: number }> {
        const token = generateToken('aps_');
        const ttlMs = this.env.get('AUTH_SESSION_TTL_HOURS') * 3600 * 1000;
        await this.repository.createSession({
            tokenHash: hashToken(token),
            kind: 'user',
            userId: user.id,
            userAgent: userAgent?.slice(0, 300) ?? null,
            expiresAt: new Date(Date.now() + ttlMs),
        });
        return { token, maxAgeSeconds: Math.floor(ttlMs / 1000) };
    }

    /** First-run bootstrap: exchange the setup code for a short session that can only create the GitHub App. */
    async startSetupSession(code: string, clientKey: string, userAgent?: string): Promise<{ token: string; maxAgeSeconds: number }> {
        if (!(await this.needsSetup()) || !this.setupCode) {
            throw new ForbiddenException('Setup is already complete; sign in with your platform account');
        }
        if (!this.setupLimiter.attempt(clientKey)) {
            throw new ForbiddenException('Too many attempts; try again later');
        }
        if (!safeEqual(code.trim(), this.setupCode)) {
            throw new ForbiddenException('Invalid setup code');
        }
        this.setupLimiter.reset(clientKey);
        const token = generateToken('aps_');
        await this.repository.createSession({
            tokenHash: hashToken(token),
            kind: 'setup',
            userAgent: userAgent?.slice(0, 300) ?? null,
            expiresAt: new Date(Date.now() + SETUP_SESSION_MS),
        });
        return { token, maxAgeSeconds: SETUP_SESSION_MS / 1000 };
    }

    async endSession(principal: Principal | null): Promise<void> {
        if (principal && principal.kind !== 'api-token' && principal.credentialId) {
            await this.repository.deleteSession(principal.credentialId);
        }
    }

    /** Called once a sign-in platform's bot is registered: retire setup access and make the bot's owner an administrator. */
    async onAppConnected(platform: string, ownerLogin: string | null | undefined): Promise<void> {
        await this.repository.deleteSetupSessions();
        this.setupCode = null;
        if (ownerLogin) {
            await this.repository.createUser({ authPlugin: platform, login: ownerLogin, role: 'admin', createdBy: `${platform}-app-owner` });
        }
    }

    // ------------------------------------------------------------------ sign in
    /** Sign someone in: the platform already proved who they are, this decides whether they may in. */
    async signIn(identity: SignInIdentity, platform: string): Promise<SignInResult> {
        const bot = await this.botOf(platform);
        const decision = decideSignIn({
            github: { id: identity.id, login: identity.login },
            byGithubId: await this.repository.findUserByGithubId(platform, identity.id),
            byLogin: await this.repository.findUserByLogin(platform, identity.login),
            appOwnerLogin: bot?.ownerLogin ?? null,
            adminLogins: csv(this.env.get('AUTH_ADMIN_LOGINS') || this.env.get('AUTH_ADMIN_GITHUB_LOGINS')),
            allowedLogins: csv(this.env.get('AUTH_ALLOWED_LOGINS') || this.env.get('AUTH_ALLOWED_GITHUB_LOGINS')),
        });
        if (decision.action === 'deny') {
            this.logger.warn(`Sign-in refused for "${identity.login}" on ${platform} (${decision.reason})`);
            // Remember who knocked (the identity was verified by the platform's own OAuth reply) so an admin can approve with a click.
            if (decision.reason === 'not-allowed') {
                await this.repository
                    .recordAccessRequest({ authPlugin: platform, githubId: identity.id, login: identity.login, name: identity.name, avatarUrl: identity.avatarUrl })
                    .then(() => this.events.emit('access'))
                    .catch(() => undefined);
            }
            return { ok: false, reason: decision.reason };
        }

        let user: AgentUser;
        if (decision.action === 'create') {
            user = await this.repository.createUser({
                authPlugin: platform,
                login: identity.login,
                role: decision.role,
                githubId: identity.id,
                name: identity.name ?? null,
                avatarUrl: identity.avatarUrl ?? null,
                createdBy: 'sign-in',
            });
        } else {
            user = (await this.repository.findUserById(decision.user.id)) as AgentUser;
        }
        const updated = await this.repository.updateUser(user.id, {
            githubId: identity.id,
            name: identity.name ?? null,
            avatarUrl: identity.avatarUrl ?? null,
            lastLoginAt: new Date(),
            // A login rename keeps the account (matched by id) but the stored login follows the platform.
        });
        return { ok: true, user: updated ?? user };
    }

    // --------------------------------------------------------------------- users
    async listUsers(): Promise<AgentUser[]> {
        return await this.repository.listUsers();
    }

    /** The stored profile of a signed-in user (avatar, display name). Null when the row is gone. */
    async profileOf(userId: string): Promise<Pick<AgentUser, 'login' | 'name' | 'avatarUrl'> | null> {
        const user = await this.repository.findUserById(userId);
        return user ? { login: user.login, name: user.name, avatarUrl: user.avatarUrl } : null;
    }

    async upsertUser(login: string, role: Role, actor: string, platform = 'github'): Promise<AgentUser> {
        if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98})$/.test(login)) throw new BadRequestException('Not a valid login');
        const existing = await this.repository.findUserByLogin(platform, login);
        if (existing) {
            if (existing.role === 'admin' && role !== 'admin') await this.assertNotLastAdmin(existing);
            return (await this.repository.updateUser(existing.id, { role })) ?? existing;
        }
        return await this.repository.createUser({ authPlugin: platform, login, role, createdBy: actor });
    }

    /** Allow a GitHub account whose identity was already verified with GitHub (see BotService.verifyPerson). */
    async addVerifiedUser(person: { platform: string; githubId: number; login: string; avatarUrl?: string | null }, role: Role, actor: string): Promise<AgentUser> {
        const byId = await this.repository.findUserByGithubId(person.platform, person.githubId);
        const existing = byId ?? (await this.repository.findUserByLogin(person.platform, person.login));
        if (existing) {
            if (existing.githubId !== null && existing.githubId !== person.githubId) {
                throw new BadRequestException('That login is already bound to a different account');
            }
            if (existing.role === 'admin' && role !== 'admin') await this.assertNotLastAdmin(existing);
            const updated = await this.repository.updateUser(existing.id, { role, githubId: person.githubId, disabled: false, avatarUrl: person.avatarUrl ?? existing.avatarUrl });
            await this.repository.deleteAccessRequestByGithubId(person.platform, person.githubId);
            return updated ?? existing;
        }
        const created = await this.repository.createUser({ authPlugin: person.platform, login: person.login, role, githubId: person.githubId, avatarUrl: person.avatarUrl ?? null, createdBy: actor });
        await this.repository.deleteAccessRequestByGithubId(person.platform, person.githubId);
        return created;
    }

    async setRole(id: string, role: Role): Promise<AgentUser> {
        const user = await this.requireUser(id);
        if (user.role === 'admin' && role !== 'admin') await this.assertNotLastAdmin(user);
        return (await this.repository.updateUser(id, { role })) ?? user;
    }

    async listAccessRequests(): Promise<AgentAccessRequest[]> {
        return await this.repository.listAccessRequests();
    }

    async approveAccessRequest(id: string, role: Role, actor: string): Promise<AgentUser> {
        const request = await this.repository.findAccessRequest(id);
        if (!request) throw new NotFoundException('Access request not found');
        return await this.addVerifiedUser({ platform: request.authPlugin, githubId: request.githubId, login: request.login, avatarUrl: request.avatarUrl }, role, actor);
    }

    async dismissAccessRequest(id: string): Promise<void> {
        if (!(await this.repository.deleteAccessRequest(id))) throw new NotFoundException('Access request not found');
    }

    async setDisabled(id: string, disabled: boolean, actingUserId?: string): Promise<AgentUser> {
        const user = await this.requireUser(id);
        if (disabled) {
            if (user.id === actingUserId) throw new BadRequestException('You cannot disable your own account');
            await this.assertNotLastAdmin(user);
        }
        const updated = await this.repository.updateUser(id, { disabled });
        if (disabled) await this.repository.deleteSessionsForUser(id);
        return updated ?? user;
    }

    async removeUser(id: string, actingUserId?: string): Promise<void> {
        const user = await this.requireUser(id);
        if (user.id === actingUserId) throw new BadRequestException('You cannot remove your own account');
        await this.assertNotLastAdmin(user);
        await this.repository.deleteUser(id);
    }

    private async requireUser(id: string): Promise<AgentUser> {
        const user = await this.repository.findUserById(id);
        if (!user) throw new NotFoundException('User not found');
        return user;
    }

    /** Never allow the platform to be left without an active administrator. */
    private async assertNotLastAdmin(user: AgentUser): Promise<void> {
        if (user.role === 'admin' && !user.disabled && (await this.repository.countActiveAdmins()) <= 1) {
            throw new BadRequestException('This is the last active administrator');
        }
    }

    async addAdminByLogin(login: string): Promise<AgentUser> {
        return await this.upsertUser(login, 'admin', 'cli');
    }

    // -------------------------------------------------------------------- tokens
    async listTokens(): Promise<AgentApiToken[]> {
        return await this.repository.listTokens();
    }

    /** The plaintext is returned exactly once; only its hash is stored. */
    async createToken(input: { name?: string; role: Role; createdBy: string; expiresInDays?: number }): Promise<{ token: string; record: AgentApiToken }> {
        const token = generateToken('apt_');
        const record = await this.repository.createToken({
            // Tokens are identified by purpose and date, never by a hand-typed label.
            name: input.name ?? `${input.role}-${new Date().toISOString().slice(0, 10)}-${token.slice(4, 8)}`,
            tokenHash: hashToken(token),
            prefix: tokenPrefix(token),
            role: input.role,
            createdBy: input.createdBy,
            expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
        });
        return { token, record };
    }

    async revokeToken(id: string): Promise<void> {
        if (!(await this.repository.revokeToken(id))) throw new NotFoundException('Token not found or already revoked');
    }
}
