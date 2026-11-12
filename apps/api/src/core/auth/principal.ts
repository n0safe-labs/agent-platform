import { AsyncLocalStorage } from 'async_hooks';

export type Role = 'admin' | 'viewer';

export interface Principal {
    /** `user` = GitHub sign-in session, `api-token` = Bearer token, `setup` = first-run bootstrap session. */
    kind: 'user' | 'api-token' | 'setup';
    login: string;
    role: Role;
    userId?: string;
    /** Session id or token id (for logout/revocation). */
    credentialId?: string;
}

const storage = new AsyncLocalStorage<{ principal: Principal | null }>();

export function runWithPrincipal<T>(principal: Principal | null, fn: () => T): T {
    return storage.run({ principal }, fn);
}

export function currentPrincipal(): Principal | null {
    return storage.getStore()?.principal ?? null;
}

/** Who to record in audit trails: always derived from the authenticated principal, never from a header. */
export function actorLabel(principal: Principal | null = currentPrincipal()): string {
    if (!principal) return 'anonymous';
    if (principal.kind === 'api-token') return `token:${principal.login}`;
    if (principal.kind === 'setup') return 'setup';
    return principal.login;
}
