import type { QueryClient } from '@tanstack/react-query';
import { createORPCClient } from '@orpc/client';
import type { ContractRouterClient } from '@orpc/contract';
import { OpenAPILink } from '@orpc/openapi-client/fetch';
import { createTanstackQueryUtils } from '@orpc/tanstack-query';
import { appContract, type AppContract } from '@agent-platform/api-contracts';

/**
 * Where the API lives, resolved AT RUNTIME so one image works on any hostname:
 * a preview, a linked service's domain, or a self-hosted deployment.
 *
 *   1. `/env.js` (served by `server.mjs`) sets `globalThis.__AGENT_PLATFORM_ENV__.apiUrl`
 *      from the container's `API_URL`. It runs before the app bundle, so the browser
 *      never bakes a build-time hostname.
 *   2. SSR reads the same `API_URL` from the process environment.
 *   3. A local `bun run dev` still works through `VITE_API_URL`, then the old default.
 */
function trimTrailingSlashes(value: string): string {
    return value.trim().replace(/\/+$/, '');
}

function runtimeApiUrl(): string {
    const injected = (globalThis as { __AGENT_PLATFORM_ENV__?: { apiUrl?: string } })
        .__AGENT_PLATFORM_ENV__?.apiUrl;
    if (typeof injected === 'string' && injected.trim()) return trimTrailingSlashes(injected);

    if (typeof process !== 'undefined' && process.env?.API_URL?.trim()) {
        return trimTrailingSlashes(process.env.API_URL);
    }

    const fromBuild = import.meta.env.VITE_API_URL as string | undefined;
    if (typeof fromBuild === 'string' && fromBuild.trim()) return trimTrailingSlashes(fromBuild);

    return 'http://localhost:9005';
}

export const apiBaseUrl = runtimeApiUrl();

/**
 * Typed oRPC client. Commands and reads go through oRPC; live updates arrive
 * over SSE (see `useEventStream`). Authentication is the cookie session (sign in with GitHub).
 */
const link = new OpenAPILink(appContract, {
    url: apiBaseUrl,
    // The session is an HttpOnly cookie set by the API; the browser attaches it, scripts never see it.
    fetch: (request, init) => globalThis.fetch(request, { ...init, credentials: 'include' }),
});

export const client = createORPCClient<ContractRouterClient<AppContract>>(link);
export const orpc = createTanstackQueryUtils(client);

export interface AuthStatus {
    authenticated: boolean;
    user: { login: string; role: 'admin' | 'viewer'; kind: 'user' | 'api-token' | 'setup'; name?: string | null; avatarUrl?: string | null } | null;
    needsSetup: boolean;
    /** Platforms people can sign in with right now (one button each); empty until one is connected. */
    providers?: Array<{ id: string; name: string }>;
    /** Name of the first one, for older servers. */
    loginProvider?: string | null;
    loginUrl: string;
}

export async function fetchAuthStatus(): Promise<AuthStatus> {
    const response = await fetch(`${apiBaseUrl}/auth/status`, { credentials: 'include' });
    if (!response.ok) throw new Error(`Auth status failed (${response.status})`);
    return (await response.json()) as AuthStatus;
}

export async function logout(): Promise<void> {
    await fetch(`${apiBaseUrl}/auth/logout`, { method: 'POST', credentials: 'include' });
}

export async function startSetup(code: string): Promise<void> {
    const response = await fetch(`${apiBaseUrl}/auth/setup`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
    });
    if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Setup failed (${response.status})`);
    }
}

/** Mark every cached query of the given contract routers stale (oRPC keys are `[[router, procedure], {input}]`). */
export function invalidateRouters(queryClient: QueryClient, ...routers: string[]): Promise<void> {
    return queryClient.invalidateQueries({
        predicate: (query) => {
            const head = query.queryKey[0];
            return Array.isArray(head) && routers.includes(String(head[0]));
        },
    });
}

/**
 * Coalesce bursts into one call. The SSE streams emit an event per token, so invalidating on each one would refetch the
 * same queries dozens of times per second.
 */
export function coalesce(fn: () => void, waitMs = 400): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(fn, waitMs);
    };
}
