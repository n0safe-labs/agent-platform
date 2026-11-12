import { describe, expect, it } from 'vitest';
import { generateToken, hashToken, safeEqual, tokenPrefix } from './token';
import { actorLabel } from './principal';
import { authorize, decideSignIn, isAllowedOrigin, safeReturnTo, type KnownUser, type SignInContext } from './auth-policy';
import type { Principal } from './principal';

const origins = ['http://localhost:3000'];
const admin: Principal = { kind: 'user', login: 'alice', role: 'admin' };
const viewer: Principal = { kind: 'user', login: 'bob', role: 'viewer' };
const token: Principal = { kind: 'api-token', login: 'ci', role: 'admin' };
const setup: Principal = { kind: 'setup', login: 'setup', role: 'admin' };
const req = (over: Partial<Parameters<typeof authorize>[0]>) =>
    authorize({ principal: admin, method: 'GET', path: '/agent-jobs/list', isPublic: false, origin: undefined, allowedOrigins: origins, ...over });

describe('tokens', () => {
    it('generates unique high-entropy tokens and hashes deterministically', () => {
        const a = generateToken('apt_');
        const b = generateToken('apt_');
        expect(a).not.toBe(b);
        expect(a.startsWith('apt_')).toBe(true);
        expect(a.length).toBeGreaterThan(40);
        expect(hashToken(a)).toBe(hashToken(a));
        expect(hashToken(a)).not.toBe(hashToken(b));
        expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
        expect(hashToken(a)).not.toContain(a);
        expect(tokenPrefix(a)).toHaveLength(8);
    });
    it('compares in constant time and handles different lengths', () => {
        expect(safeEqual('abc', 'abc')).toBe(true);
        expect(safeEqual('abc', 'abd')).toBe(false);
        expect(safeEqual('abc', 'abcd')).toBe(false);
        expect(safeEqual('', 'x')).toBe(false);
    });
});

describe('authorize', () => {
    it('lets public routes through and rejects anonymous requests everywhere else', () => {
        expect(req({ principal: null, isPublic: true })).toEqual({ ok: true });
        expect(req({ principal: null })).toMatchObject({ ok: false, status: 401 });
    });

    it('viewers are read-only; admins and admin tokens can write', () => {
        expect(req({ principal: viewer })).toEqual({ ok: true });
        expect(req({ principal: viewer, method: 'POST', origin: origins[0] })).toMatchObject({ ok: false, status: 403 });
        expect(req({ principal: admin, method: 'POST', origin: origins[0] })).toEqual({ ok: true });
        expect(req({ principal: token, method: 'POST' })).toEqual({ ok: true });
    });

    it('lets a viewer use explicitly viewer-writable routes (logout) but still enforces CSRF', () => {
        expect(req({ principal: viewer, method: 'POST', origin: origins[0], allowViewerWrite: true })).toEqual({ ok: true });
        expect(req({ principal: viewer, method: 'POST', allowViewerWrite: true })).toMatchObject({ ok: false, status: 403 });
    });

    it('requires the admin role for admin-only routes, even for reads', () => {
        expect(req({ principal: viewer, requiredRole: 'admin' })).toMatchObject({ ok: false, status: 403 });
        expect(req({ principal: admin, requiredRole: 'admin' })).toEqual({ ok: true });
    });

    it('blocks CSRF: a cookie session cannot change state without an allowed Origin', () => {
        expect(req({ method: 'POST' })).toMatchObject({ ok: false, status: 403 });
        expect(req({ method: 'POST', origin: 'http://evil.example' })).toMatchObject({ ok: false, status: 403 });
        expect(req({ method: 'DELETE', origin: 'http://localhost:3000/' })).toEqual({ ok: true });
        // Bearer tokens are explicit credentials, not ambient: no Origin needed.
        expect(req({ principal: token, method: 'POST' })).toEqual({ ok: true });
        // Reads never need it.
        expect(req({ method: 'GET' })).toEqual({ ok: true });
    });

    it('confines the setup session to code-host onboarding', () => {
        expect(req({ principal: setup, path: '/code-host/manifest', method: 'POST', origin: origins[0] })).toEqual({ ok: true });
        expect(req({ principal: setup, path: '/code-host/status' })).toEqual({ ok: true });
        expect(req({ principal: setup, path: '/agent-jobs/list' })).toMatchObject({ ok: false, status: 403 });
        // The setup session carries the admin role, so user/token management must be out of reach by PATH.
        for (const path of ['/auth/users', '/auth/users/upsert', '/auth/tokens', '/auth/tokens/create', '/auth/users/remove']) {
            expect(req({ principal: setup, path, requiredRole: 'admin' }), path).toMatchObject({ ok: false, status: 403 });
        }
        expect(req({ principal: setup, path: '/auth/status' })).toEqual({ ok: true });
        expect(req({ principal: setup, path: '/auth/logout', method: 'POST', origin: origins[0] })).toEqual({ ok: true });
        expect(req({ principal: setup, path: '/agent-jobs/create', method: 'POST', origin: origins[0] })).toMatchObject({ ok: false, status: 403 });
        expect(req({ principal: setup, path: '/code-host/../agent-jobs/list' })).toMatchObject({ ok: false, status: 403 });
    });
});

describe('isAllowedOrigin / safeReturnTo', () => {
    it('matches exact origins only', () => {
        expect(isAllowedOrigin('http://localhost:3000', origins)).toBe(true);
        expect(isAllowedOrigin('http://localhost:3000.evil.com', origins)).toBe(false);
        expect(isAllowedOrigin('http://localhost:3001', origins)).toBe(false);
        expect(isAllowedOrigin(undefined, origins)).toBe(false);
        expect(isAllowedOrigin('null', origins)).toBe(false);
    });
    it('accepts only relative same-site paths (no open redirect)', () => {
        expect(safeReturnTo('/jobs/abc?x=1')).toBe('/jobs/abc?x=1');
        for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', 'javascript:alert(1)', '/a\nb', '', undefined, 'x/y', `/${'a'.repeat(600)}`]) {
            expect(safeReturnTo(bad as string | undefined), String(bad)).toBe('/');
        }
    });
});

describe('actorLabel', () => {
    it('derives the audit actor from the principal, never from a client header', () => {
        expect(actorLabel(admin)).toBe('alice');
        expect(actorLabel(token)).toBe('token:ci');
        expect(actorLabel(setup)).toBe('setup');
        expect(actorLabel(null)).toBe('anonymous');
    });
});

describe('decideSignIn', () => {
    const user = (over: Partial<KnownUser> = {}): KnownUser => ({ id: 'u1', login: 'alice', githubId: null, role: 'viewer', disabled: false, ...over });
    const ctx = (over: Partial<SignInContext> = {}): SignInContext => ({
        github: { id: 42, login: 'Alice' },
        byGithubId: null,
        byLogin: null,
        appOwnerLogin: 'owner',
        adminLogins: [],
        allowedLogins: [],
        ...over,
    });

    it('denies strangers by default', () => {
        expect(decideSignIn(ctx())).toEqual({ action: 'deny', reason: 'not-allowed' });
    });
    it('makes the GitHub App owner an administrator (case-insensitive)', () => {
        expect(decideSignIn(ctx({ github: { id: 1, login: 'OWNER' } }))).toEqual({ action: 'create', role: 'admin' });
    });
    it('honours env admin and viewer allowlists', () => {
        expect(decideSignIn(ctx({ adminLogins: ['alice'] }))).toEqual({ action: 'create', role: 'admin' });
        expect(decideSignIn(ctx({ allowedLogins: ['ALICE'] }))).toEqual({ action: 'create', role: 'viewer' });
    });
    it('binds the immutable GitHub id on first sign-in of a pre-registered user', () => {
        const u = user();
        expect(decideSignIn(ctx({ byLogin: u }))).toEqual({ action: 'allow-existing', user: u, bindGithubId: true });
    });
    it('refuses a recycled login already bound to another GitHub account', () => {
        expect(decideSignIn(ctx({ byLogin: user({ githubId: 7 }) }))).toEqual({ action: 'deny', reason: 'github-id-mismatch' });
    });
    it('prefers the GitHub id over the login string (a renamed user keeps their account)', () => {
        const u = user({ login: 'old-name', githubId: 42, role: 'admin' });
        expect(decideSignIn(ctx({ byGithubId: u }))).toEqual({ action: 'allow-existing', user: u, bindGithubId: false });
    });
    it('refuses disabled users on every path, even if allowlisted', () => {
        expect(decideSignIn(ctx({ byGithubId: user({ githubId: 42, disabled: true }) }))).toEqual({ action: 'deny', reason: 'disabled' });
        expect(decideSignIn(ctx({ byLogin: user({ disabled: true }), adminLogins: ['alice'] }))).toEqual({ action: 'deny', reason: 'disabled' });
    });
});
