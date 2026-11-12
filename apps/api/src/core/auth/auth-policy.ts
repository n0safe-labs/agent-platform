import type { Principal, Role } from './principal';

/**
 * Pure authorization policy for HTTP requests. The Nest guard is a thin wrapper around this so
 * every rule is unit tested without a server.
 */
export type AuthDecision = { ok: true } | { ok: false; status: 401 | 403; reason: string };

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isSafeMethod(method: string): boolean {
    return SAFE_METHODS.has(method.toUpperCase());
}

/**
 * The setup session may only reach the code host's onboarding routes plus its own session info and
 * sign-out. In particular NOT user/token management: the session carries the admin role.
 */
export function isSetupPath(path: string): boolean {
    // Only canonical paths: no dot segments, empty segments or encoded dots/slashes to smuggle past the prefix.
    if (path.includes('..') || path.includes('//') || /%2e|%2f|%5c|\\/i.test(path)) return false;
    return path === '/code-host' || path.startsWith('/code-host/') || path === '/auth/status' || path === '/auth/logout';
}

export interface AuthorizeInput {
    principal: Principal | null;
    method: string;
    path: string;
    isPublic: boolean;
    requiredRole?: Role;
    /** Routes every signed-in user may POST to (e.g. logout). */
    allowViewerWrite?: boolean;
    /** `Origin` header of the request, if any. */
    origin?: string;
    allowedOrigins: readonly string[];
}

export function authorize(input: AuthorizeInput): AuthDecision {
    if (input.isPublic) return { ok: true };

    const { principal } = input;
    if (!principal) return { ok: false, status: 401, reason: 'Authentication required' };

    if (principal.kind === 'setup' && !isSetupPath(input.path)) {
        return { ok: false, status: 403, reason: 'Setup mode: only the GitHub App can be created until you sign in with GitHub' };
    }

    // Cookie sessions are ambient credentials, so state-changing requests must come from our dashboard.
    // Bearer tokens are explicit and not subject to CSRF.
    if (principal.kind !== 'api-token' && !isSafeMethod(input.method) && !isAllowedOrigin(input.origin, input.allowedOrigins)) {
        return { ok: false, status: 403, reason: 'Cross-origin request refused' };
    }

    if (input.requiredRole === 'admin' && principal.role !== 'admin') {
        return { ok: false, status: 403, reason: 'Administrator role required' };
    }
    // Viewers are read-only.
    if (principal.role === 'viewer' && !isSafeMethod(input.method) && !input.allowViewerWrite) {
        return { ok: false, status: 403, reason: 'Viewers have read-only access' };
    }
    return { ok: true };
}

export function isAllowedOrigin(origin: string | undefined, allowed: readonly string[]): boolean {
    if (!origin) return false;
    const normalized = origin.replace(/\/+$/, '');
    return allowed.some((candidate) => candidate.replace(/\/+$/, '') === normalized);
}

/** Only same-site relative paths are valid post-login destinations (no open redirects). */
export function safeReturnTo(value: string | undefined | null): string {
    if (!value) return '/';
    if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
    if (/[\u0000-\u001f\\]/.test(value)) return '/';
    if (value.length > 512) return '/';
    return value;
}

// ---------------------------------------------------------------------------
// Sign-in decision
// ---------------------------------------------------------------------------

export interface KnownUser {
    id: string;
    login: string;
    githubId: number | null;
    role: Role;
    disabled: boolean;
}

export interface SignInContext {
    github: { id: number; login: string };
    byGithubId: KnownUser | null;
    byLogin: KnownUser | null;
    /** Login of the account that created the GitHub App (always an administrator). */
    appOwnerLogin?: string | null;
    adminLogins: readonly string[];
    allowedLogins: readonly string[];
}

export type SignInDecision =
    | { action: 'allow-existing'; user: KnownUser; bindGithubId: boolean }
    | { action: 'create'; role: Role }
    | { action: 'deny'; reason: 'disabled' | 'not-allowed' | 'github-id-mismatch' };

const lc = (value: string) => value.trim().toLowerCase();

export function decideSignIn(context: SignInContext): SignInDecision {
    const login = lc(context.github.login);

    // An account already bound to this immutable GitHub id always wins over a login string.
    if (context.byGithubId) {
        return context.byGithubId.disabled
            ? { action: 'deny', reason: 'disabled' }
            : { action: 'allow-existing', user: context.byGithubId, bindGithubId: false };
    }

    if (context.byLogin) {
        // Same login but already bound to a DIFFERENT GitHub account (login recycled): refuse.
        if (context.byLogin.githubId !== null && context.byLogin.githubId !== context.github.id) {
            return { action: 'deny', reason: 'github-id-mismatch' };
        }
        return context.byLogin.disabled
            ? { action: 'deny', reason: 'disabled' }
            : { action: 'allow-existing', user: context.byLogin, bindGithubId: context.byLogin.githubId === null };
    }

    if (context.appOwnerLogin && lc(context.appOwnerLogin) === login) return { action: 'create', role: 'admin' };
    if (context.adminLogins.map(lc).includes(login)) return { action: 'create', role: 'admin' };
    if (context.allowedLogins.map(lc).includes(login)) return { action: 'create', role: 'viewer' };
    return { action: 'deny', reason: 'not-allowed' };
}
