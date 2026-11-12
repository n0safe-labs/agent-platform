import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service';
import { hashToken } from './token';

/** In-memory stand-in for AuthRepository (same contract, no database). */
class FakeRepo {
    users: any[] = [];
    sessions: any[] = [];
    tokens: any[] = [];
    private n = 0;
    id = () => `id-${++this.n}`;
    async findUserById(id: string) { return this.users.find((u) => u.id === id) ?? null; }
    async findUserByGithubId(p: string, g: number) { return this.users.find((u) => u.authPlugin === p && u.githubId === g) ?? null; }
    async findUserByLogin(p: string, l: string) { return this.users.find((u) => u.authPlugin === p && u.login === l.toLowerCase()) ?? null; }
    async listUsers() { return [...this.users]; }
    async createUser(v: any) {
        const existing = await this.findUserByLogin(v.authPlugin ?? 'github', v.login);
        if (existing) return existing;
        const user = { id: this.id(), authPlugin: 'github', githubId: null, name: null, avatarUrl: null, disabled: false, createdAt: new Date(), lastLoginAt: null, ...v, login: v.login.toLowerCase() };
        this.users.push(user);
        return user;
    }
    async updateUser(id: string, v: any) { const u = await this.findUserById(id); if (!u) return null; Object.assign(u, v); return u; }
    async deleteUser(id: string) { this.users = this.users.filter((u) => u.id !== id); this.sessions = this.sessions.filter((s) => s.userId !== id); }
    async countActiveAdmins() { return this.users.filter((u) => u.role === 'admin' && !u.disabled).length; }
    async createSession(v: any) { const s = { id: this.id(), createdAt: new Date(), lastSeenAt: new Date(), ...v }; this.sessions.push(s); return s; }
    async findSessionByHash(h: string) { return this.sessions.find((s) => s.tokenHash === h) ?? null; }
    async touchSession() {}
    async deleteSession(id: string) { this.sessions = this.sessions.filter((s) => s.id !== id); }
    async deleteSetupSessions() { this.sessions = this.sessions.filter((s) => s.kind !== 'setup'); }
    async deleteSessionsForUser(id: string) { this.sessions = this.sessions.filter((s) => s.userId !== id); }
    async deleteExpiredSessions() {}
    async createToken(v: any) { const t = { id: this.id(), createdAt: new Date(), lastUsedAt: null, revokedAt: null, expiresAt: null, ...v }; this.tokens.push(t); return t; }
    async findTokenByHash(h: string) { return this.tokens.find((t) => t.tokenHash === h) ?? null; }
    async listTokens() { return [...this.tokens]; }
    async touchToken() {}
    requests: any[] = [];
    async recordAccessRequest(p: any) {
        const e = this.requests.find((r) => r.authPlugin === p.authPlugin && r.githubId === p.githubId);
        if (e) { e.attempts += 1; Object.assign(e, { login: p.login.toLowerCase() }); return; }
        this.requests.push({ id: this.id(), attempts: 1, lastRequestedAt: new Date(), name: null, avatarUrl: null, ...p, login: p.login.toLowerCase() });
    }
    async listAccessRequests() { return [...this.requests]; }
    async findAccessRequest(id: string) { return this.requests.find((r) => r.id === id) ?? null; }
    async deleteAccessRequest(id: string) { const n = this.requests.length; this.requests = this.requests.filter((r) => r.id !== id); return this.requests.length < n; }
    async deleteAccessRequestByGithubId(p: string, g: number) { this.requests = this.requests.filter((r) => !(r.authPlugin === p && r.githubId === g)); }
    async revokeToken(id: string) { const t = this.tokens.find((x) => x.id === id && !x.revokedAt); if (!t) return false; t.revokedAt = new Date(); return true; }
}

function setup(over: { app?: any; env?: Record<string, unknown> } = {}) {
    const repo = new FakeRepo();
    const state = { app: over.app ?? null as any };
    const config: Record<string, unknown> = {
        API_PORT: 3005, WEB_URL: 'http://localhost:3000', API_CORS_ORIGINS: '', AUTH_BASE_URL: '', AUTH_SETUP_CODE: 'setup-code-123',
        AUTH_ADMIN_GITHUB_LOGINS: '', AUTH_ALLOWED_GITHUB_LOGINS: '', AUTH_SESSION_TTL_HOURS: 168, ...over.env,
    };
    // The code host plugin answers "who is the bot?": null until an app exists, then its owner.
    const github = { manifest: { id: 'github', name: 'GitHub' }, getBot: async () => (state.app ? { ownerLogin: state.app.ownerLogin ?? null } : null), signIn: {} };
    const registry = {
        platform: async (id: string) => {
            if (id !== 'github') throw new Error('not enabled');
            return { plugin: github, ctx: {} };
        },
        // Platforms that can sign people in right now: GitHub once its app exists.
        signInOptions: async () => (state.app ? [{ plugin: github, ctx: {} }] : []),
    };
    const service = new AuthService({ get: (k: string) => config[k] } as never, repo as never, registry as never, { emit: vi.fn() } as never);
    return { service, repo, state };
}
const appRow = { ownerLogin: 'Owner', clientId: 'cid' };

describe('AuthService: sessions and tokens', () => {
    it('reports the stored avatar and display name of a signed-in user, and nothing for a missing row', async () => {
        const { service, repo } = setup({ app: appRow });
        const user = await repo.createUser({ login: 'alice', name: 'Alice A', avatarUrl: 'https://img/alice.png', role: 'admin', githubId: 1 });
        expect(await service.profileOf(user.id)).toEqual({ login: 'alice', name: 'Alice A', avatarUrl: 'https://img/alice.png' });
        // A deleted user (or a stale session) must not crash the status route.
        expect(await service.profileOf('gone')).toBeNull();
    });

    it('stores only a hash of the session token and authenticates it', async () => {
        const { service, repo, state } = setup({ app: appRow });
        const user = await repo.createUser({ login: 'alice', role: 'admin', githubId: 1 });
        const { token } = await service.startUserSession(user as never, 'ua');
        expect(repo.sessions[0].tokenHash).toBe(hashToken(token));
        expect(JSON.stringify(repo.sessions)).not.toContain(token);
        expect(await service.authenticate({ sessionToken: token })).toMatchObject({ kind: 'user', login: 'alice', role: 'admin' });
        expect(state.app).toBeTruthy();
    });

    it('rejects unknown, expired and disabled-user sessions', async () => {
        const { service, repo } = setup({ app: appRow });
        const user = await repo.createUser({ login: 'alice', role: 'viewer', githubId: 1 });
        expect(await service.authenticate({ sessionToken: 'aps_nope' })).toBeNull();
        expect(await service.authenticate({})).toBeNull();

        const { token } = await service.startUserSession(user as never);
        repo.sessions[0].expiresAt = new Date(Date.now() - 1000);
        expect(await service.authenticate({ sessionToken: token })).toBeNull();

        const second = await service.startUserSession(user as never);
        await repo.updateUser(user.id, { disabled: true });
        expect(await service.authenticate({ sessionToken: second.token })).toBeNull();
    });

    it('authenticates API tokens, honours revocation and expiry, and never falls back to a cookie on a bad Bearer', async () => {
        const { service, repo } = setup({ app: appRow });
        const user = await repo.createUser({ login: 'alice', role: 'admin', githubId: 1 });
        const session = await service.startUserSession(user as never);
        const { token, record } = await service.createToken({ name: 'ci', role: 'viewer', createdBy: 'alice' });

        expect(repo.tokens[0].tokenHash).toBe(hashToken(token));
        expect(JSON.stringify(repo.tokens)).not.toContain(token);
        expect(await service.authenticate({ bearer: token })).toMatchObject({ kind: 'api-token', login: 'ci', role: 'viewer' });

        // A wrong Bearer alongside a valid cookie must NOT authenticate as the cookie's user.
        expect(await service.authenticate({ bearer: 'apt_wrong', sessionToken: session.token })).toBeNull();

        repo.tokens[0].expiresAt = new Date(Date.now() - 1000);
        expect(await service.authenticate({ bearer: token })).toBeNull();
        repo.tokens[0].expiresAt = null;
        await service.revokeToken(record.id);
        expect(await service.authenticate({ bearer: token })).toBeNull();
        await expect(service.revokeToken(record.id)).rejects.toThrow();
    });
});

describe('AuthService: first-run setup', () => {
    let ctx: ReturnType<typeof setup>;
    beforeEach(async () => {
        ctx = setup();
        await ctx.service.onApplicationBootstrap();
    });

    it('exchanges the right code for a setup session; the setup principal is admin-limited by the guard', async () => {
        expect(await ctx.service.needsSetup()).toBe(true);
        const { token } = await ctx.service.startSetupSession('setup-code-123', 'ip1');
        expect(await ctx.service.authenticate({ sessionToken: token })).toMatchObject({ kind: 'setup' });
    });

    it('rejects a wrong code and rate-limits guessing (5 tries per client)', async () => {
        for (let i = 0; i < 5; i += 1) await expect(ctx.service.startSetupSession(`wrong-${i}`, 'ip1')).rejects.toThrow('Invalid setup code');
        await expect(ctx.service.startSetupSession('setup-code-123', 'ip1')).rejects.toThrow('Too many attempts');
        // A different client is not locked out by someone else's guesses.
        await expect(ctx.service.startSetupSession('setup-code-123', 'ip2')).resolves.toBeTruthy();
    });

    it('generates a random setup code when none is configured', async () => {
        const random = setup({ env: { AUTH_SETUP_CODE: '' } });
        await random.service.onApplicationBootstrap();
        await expect(random.service.startSetupSession('', 'ip')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('stops working as soon as a GitHub App exists, and kills setup sessions', async () => {
        const { token } = await ctx.service.startSetupSession('setup-code-123', 'ip1');
        ctx.state.app = appRow; // the App got registered
        await ctx.service.onAppConnected('github', 'Owner');
        expect(await ctx.service.authenticate({ sessionToken: token })).toBeNull();
        await expect(ctx.service.startSetupSession('setup-code-123', 'ip3')).rejects.toThrow('already complete');
        // The App owner becomes the first administrator.
        expect(ctx.repo.users[0]).toMatchObject({ login: 'owner', role: 'admin' });
    });

    it('a setup session is invalid once an App exists even if it was not cleaned up', async () => {
        const { token } = await ctx.service.startSetupSession('setup-code-123', 'ip1');
        ctx.state.app = appRow;
        expect(await ctx.service.authenticate({ sessionToken: token })).toBeNull();
    });
});

describe('AuthService: sign in and user management', () => {
    it('signs in the App owner as admin, binds the GitHub id, and refuses strangers', async () => {
        const { service, repo } = setup({ app: appRow });
        const ok = await service.signIn({ id: 10, login: 'OWNER', name: 'O', avatarUrl: 'a' }, 'github');
        expect(ok).toMatchObject({ ok: true, user: { login: 'owner', role: 'admin', githubId: 10 } });
        expect(await service.signIn({ id: 11, login: 'mallory' }, 'github')).toEqual({ ok: false, reason: 'not-allowed' });
        expect(repo.users).toHaveLength(1);
    });

    it('lets an admin pre-register a login, then binds it on first sign-in; a different account with that login is refused after binding', async () => {
        const { service } = setup({ app: appRow });
        await service.upsertUser('bob', 'viewer', 'owner');
        expect(await service.signIn({ id: 20, login: 'bob' }, 'github')).toMatchObject({ ok: true, user: { githubId: 20, role: 'viewer' } });
        expect(await service.signIn({ id: 21, login: 'bob' }, 'github')).toEqual({ ok: false, reason: 'github-id-mismatch' });
    });

    it('honours env allowlists', async () => {
        const { service } = setup({ app: appRow, env: { AUTH_ADMIN_GITHUB_LOGINS: 'root', AUTH_ALLOWED_GITHUB_LOGINS: 'reader' } });
        expect(await service.signIn({ id: 1, login: 'root' }, 'github')).toMatchObject({ ok: true, user: { role: 'admin' } });
        expect(await service.signIn({ id: 2, login: 'reader' }, 'github')).toMatchObject({ ok: true, user: { role: 'viewer' } });
    });

    it('protects against self-lockout and removing the last administrator', async () => {
        const { service, repo } = setup({ app: appRow });
        const admin = (await service.signIn({ id: 1, login: 'owner' }, 'github')) as any;
        await expect(service.setDisabled(admin.user.id, true, admin.user.id)).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.removeUser(admin.user.id, admin.user.id)).rejects.toBeInstanceOf(BadRequestException);
        // Even another admin acting cannot remove / demote the LAST active admin.
        await expect(service.removeUser(admin.user.id, 'someone-else')).rejects.toThrow('last active administrator');
        await expect(service.upsertUser('owner', 'viewer', 'x')).rejects.toThrow('last active administrator');
        expect(repo.users).toHaveLength(1);

        await service.upsertUser('second', 'admin', 'owner');
        await expect(service.upsertUser('owner', 'viewer', 'second')).resolves.toBeTruthy(); // now allowed
    });

    it('disabling a user ends their sessions immediately', async () => {
        const { service, repo } = setup({ app: appRow });
        await service.upsertUser('second', 'admin', 'owner');
        const bob = (await service.signIn({ id: 5, login: 'owner' }, 'github')) as any;
        const bobSession = await service.startUserSession(bob.user);
        await service.setDisabled(bob.user.id, true, 'someone-else');
        expect(await service.authenticate({ sessionToken: bobSession.token })).toBeNull();
        expect(repo.sessions).toHaveLength(0);
    });

    it('identities are per platform: the same id or login on another platform is a different, unknown person', async () => {
        const { service, repo } = setup({ app: appRow, env: { AUTH_ADMIN_GITHUB_LOGINS: '', AUTH_ALLOWED_GITHUB_LOGINS: '' } });
        await service.addVerifiedUser({ platform: 'github', githubId: 7, login: 'alice' }, 'admin', 'owner');
        // GitLab account #7, and another one that happens to be called alice: neither is the GitHub alice.
        expect(await service.signIn({ id: 7, login: 'mallory' }, 'gitlab')).toEqual({ ok: false, reason: 'not-allowed' });
        expect(await service.signIn({ id: 99, login: 'alice' }, 'gitlab')).toEqual({ ok: false, reason: 'not-allowed' });
        // Their request to get in is recorded per platform, so approving it creates a GitLab user, not a GitHub one.
        expect(repo.requests.map((r) => `${r.authPlugin}:${r.githubId}`).sort()).toEqual(['gitlab:7', 'gitlab:99']);
        const approved = await service.approveAccessRequest(repo.requests[0].id, 'viewer', 'owner');
        expect(approved).toMatchObject({ authPlugin: 'gitlab' });
        expect(repo.users.map((u) => `${u.authPlugin}:${u.login}`).sort()).toEqual(['github:alice', 'gitlab:mallory']);
    });

    it('validates GitHub logins', async () => {
        const { service } = setup({ app: appRow });
        for (const bad of ['', 'a b', '../x', '-lead', 'x'.repeat(120), 'semi;colon']) {
            await expect(service.upsertUser(bad, 'viewer', 'o'), bad).rejects.toBeInstanceOf(BadRequestException);
        }
    });
});

describe('AuthService: URLs and origins', () => {
    it('derives a stable browser-facing base URL and the CORS/CSRF origin set', () => {
        const a = setup().service;
        expect(a.authBaseUrl()).toBe('http://localhost:3005');
        expect(a.secureCookies()).toBe(false);
        expect(a.allowedOrigins()).toEqual(['http://localhost:3000']);
        const b = setup({ env: { AUTH_BASE_URL: 'https://api.example.com/', API_CORS_ORIGINS: 'https://x.example.com, https://y.example.com/' } }).service;
        expect(b.authBaseUrl()).toBe('https://api.example.com');
        expect(b.secureCookies()).toBe(true);
        expect(b.allowedOrigins()).toEqual(['http://localhost:3000', 'https://x.example.com', 'https://y.example.com']);
    });
});

describe('AuthService: access requests and verified adds', () => {
    it('records a denied sign-in as an access request (once per person, counting attempts) but not other denials', async () => {
        const { service, repo } = setup({ app: appRow });
        await service.signIn({ id: 50, login: 'Newbie', name: 'N', avatarUrl: 'a' }, 'github');
        await service.signIn({ id: 50, login: 'Newbie' }, 'github');
        expect(repo.requests).toHaveLength(1);
        expect(repo.requests[0]).toMatchObject({ githubId: 50, login: 'newbie', attempts: 2 });

        const user = await repo.createUser({ login: 'gone', role: 'viewer', githubId: 60, disabled: true });
        await service.signIn({ id: 60, login: 'gone' }, 'github');
        expect(repo.requests.find((r) => r.githubId === 60)).toBeUndefined(); // disabled is not "asking for access"
        expect(user.disabled).toBe(true);
    });

    it('approving a request creates the user bound to the GitHub id and clears the request; they can then sign in', async () => {
        const { service, repo } = setup({ app: appRow });
        await service.signIn({ id: 50, login: 'newbie' }, 'github');
        const requestId = repo.requests[0].id;
        const user = await service.approveAccessRequest(requestId, 'viewer', 'owner');
        expect(user).toMatchObject({ login: 'newbie', githubId: 50, role: 'viewer' });
        expect(repo.requests).toHaveLength(0);
        expect(await service.signIn({ id: 50, login: 'newbie' }, 'github')).toMatchObject({ ok: true });
        await expect(service.approveAccessRequest(requestId, 'viewer', 'owner')).rejects.toThrow('not found');
    });

    it('dismissing removes the request without granting access', async () => {
        const { service, repo } = setup({ app: appRow });
        await service.signIn({ id: 50, login: 'newbie' }, 'github');
        await service.dismissAccessRequest(repo.requests[0].id);
        expect(repo.requests).toHaveLength(0);
        expect(repo.users).toHaveLength(0);
        await expect(service.dismissAccessRequest('nope')).rejects.toThrow('not found');
    });

    it('adds a verified person, re-enables a disabled one, and refuses a login bound to another GitHub id', async () => {
        const { service, repo } = setup({ app: appRow });
        const added = await service.addVerifiedUser({ platform: 'github', githubId: 70, login: 'Amy' }, 'viewer', 'owner');
        expect(added).toMatchObject({ login: 'amy', githubId: 70, role: 'viewer' });
        await repo.updateUser(added.id, { disabled: true });
        expect(await service.addVerifiedUser({ platform: 'github', githubId: 70, login: 'amy' }, 'admin', 'owner')).toMatchObject({ disabled: false, role: 'admin' });
        await expect(service.addVerifiedUser({ platform: 'github', githubId: 71, login: 'amy' }, 'viewer', 'owner')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('changes roles but never demotes the last administrator', async () => {
        const { service } = setup({ app: appRow });
        const owner = (await service.signIn({ id: 1, login: 'owner' }, 'github')) as any;
        await expect(service.setRole(owner.user.id, 'viewer')).rejects.toThrow('last active administrator');
        const other = await service.addVerifiedUser({ platform: 'github', githubId: 2, login: 'second' }, 'admin', 'owner');
        await expect(service.setRole(owner.user.id, 'viewer')).resolves.toMatchObject({ role: 'viewer' });
        await expect(service.setRole(other.id, 'viewer')).rejects.toThrow('last active administrator');
    });

    it('names tokens from role and date when no name is given', async () => {
        const { service } = setup({ app: appRow });
        const { record } = await service.createToken({ role: 'viewer', createdBy: 'owner' });
        expect(record.name).toMatch(/^viewer-\d{4}-\d{2}-\d{2}-[A-Za-z0-9_-]{4}$/);
    });
});
