/** Plugins can own a few browser-facing routes: `/plugins/<id>/<path>` (OAuth callbacks, install redirects...). */

export interface PluginPrincipal {
    login: string;
    role: 'admin' | 'viewer';
    kind: 'user' | 'api-token' | 'setup';
}

export interface PluginHttpRequest {
    method: string;
    /** Path below `/plugins/<id>/`, no leading slash. */
    path: string;
    query: Record<string, string>;
    headers: Record<string, string | undefined>;
    cookies: Record<string, string>;
    /** Who is calling (null when anonymous). Routes declared `public` still get this when available. */
    principal: PluginPrincipal | null;
}

export interface PluginCookie {
    name: string;
    value: string;
    maxAgeSeconds: number;
}

export type PluginHttpResponse =
    | {
          type: 'redirect';
          location: string;
          cookies?: PluginCookie[];
          clearCookies?: string[];
          /** The bot was just registered: the core retires the first-run setup session and promotes the owner. */
          registered?: { ownerLogin: string | null };
      }
    | { type: 'json'; status?: number; body: unknown }
    | { type: 'text'; status?: number; body: string };

/**
 * A failure the person using the dashboard can act on (wrong token, missing permission, unknown repository). The core
 * answers with `status` (a 4xx) and shows `message` as is, instead of a generic "internal error". Never put secrets in it.
 */
export class PluginUserError extends Error {
    constructor(
        message: string,
        readonly status: number = 400,
    ) {
        super(message);
        this.name = 'PluginUserError';
    }
}
