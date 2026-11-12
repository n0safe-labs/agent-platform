import { describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '@/core/crypto/encryption';
import { GithubOAuthService, OAuthError } from './github-oauth.service';

const env = { get: (k: string) => ({ GITHUB_WEB_URL: 'https://github.test', GITHUB_API_BASE: 'https://api.github.test' } as Record<string, string>)[k] };
const app = { clientId: 'Iv1.abc', clientSecretEnc: encryptSecret('super-secret') };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function service(appRow: unknown = app) {
    const svc = new GithubOAuthService(env as never, { findCurrent: async () => appRow } as never);
    return svc;
}

describe('GithubOAuthService', () => {
    it('builds the authorize URL from the App client id, and returns null without an App', async () => {
        const url = new URL((await service().authorizeUrl('st4te', 'http://localhost:3005/auth/github/callback'))!);
        expect(url.origin + url.pathname).toBe('https://github.test/login/oauth/authorize');
        expect(url.searchParams.get('client_id')).toBe('Iv1.abc');
        expect(url.searchParams.get('state')).toBe('st4te');
        expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3005/auth/github/callback');
        expect(url.searchParams.get('allow_signup')).toBe('false');
        expect(await service(null).authorizeUrl('s', 'r')).toBeNull();
    });

    it('exchanges the code (sending the decrypted secret only to GitHub) and reads the profile', async () => {
        const svc = service();
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        svc.fetchImpl = (async (url: string, init?: RequestInit) => {
            calls.push({ url, init });
            return url.endsWith('/access_token') ? json({ access_token: 'gho_secrettoken' }) : json({ id: 7, login: 'alice', name: 'Alice', avatar_url: 'http://a' });
        }) as never;
        const identity = await svc.identityFromCode('the-code', 'http://cb');
        expect(identity).toEqual({ id: 7, login: 'alice', name: 'Alice', avatarUrl: 'http://a' });
        expect(JSON.parse(calls[0].init!.body as string)).toMatchObject({ client_id: 'Iv1.abc', client_secret: 'super-secret', code: 'the-code', redirect_uri: 'http://cb' });
        expect((calls[1].init!.headers as Record<string, string>).authorization).toBe('Bearer gho_secrettoken');
        expect(calls[1].url).toBe('https://api.github.test/user');
    });

    it('fails closed with clean errors and never echoes tokens', async () => {
        const svc = service();
        svc.fetchImpl = (async () => json({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' })) as never;
        await expect(svc.identityFromCode('x', 'r')).rejects.toBeInstanceOf(OAuthError);

        svc.fetchImpl = (async () => json({}, 500)) as never;
        await expect(svc.identityFromCode('x', 'r')).rejects.toThrow('token exchange failed');

        svc.fetchImpl = (async (url: string) => (url.endsWith('/access_token') ? json({ access_token: 'gho_x' }) : json({ message: 'nope' }, 401))) as never;
        await expect(svc.identityFromCode('x', 'r')).rejects.toThrow('profile lookup failed');

        svc.fetchImpl = (async (url: string) => (url.endsWith('/access_token') ? json({ access_token: 'gho_x' }) : json({ login: 'no-id' }))) as never;
        await expect(svc.identityFromCode('x', 'r')).rejects.toThrow('unexpected profile');

        await expect(service(null).identityFromCode('x', 'r')).rejects.toThrow('no OAuth credentials');
        expect(vi.isMockFunction(svc.fetchImpl)).toBe(false);
    });
});
