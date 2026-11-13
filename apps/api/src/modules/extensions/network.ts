/** Whether `hostname` is one of `allowed` or a subdomain of one (`api.example.com` yes, `badexample.com` no). */
export function hostAllowed(hostname: string, allowed: readonly string[]): boolean {
    const host = hostname.toLowerCase().replace(/\.$/, '');
    if (!host) return false;
    return allowed.some((entry) => {
        const base = entry.toLowerCase().replace(/\.$/, '');
        return base !== '' && (host === base || host.endsWith(`.${base}`));
    });
}

export const EXTENSION_FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

type FetchFn = typeof fetch;

export class ExtensionNetworkError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ExtensionNetworkError';
    }
}

/**
 * A `fetch` that only reaches the hosts the extension's manifest names (subdomains included), and only when the
 * `network` permission was granted. Redirects are followed by hand so a redirect cannot leave the allowed hosts.
 * Every request is cut off after 15 seconds.
 */
export function confinedFetch(input: { pluginId: string; allowedHosts: readonly string[]; networkGranted: boolean; base?: FetchFn }): FetchFn {
    const base: FetchFn = input.base ?? fetch;
    const check = (url: URL): void => {
        if (!input.networkGranted) throw new ExtensionNetworkError(`Extension "${input.pluginId}" has no network permission: an administrator must grant it`);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ExtensionNetworkError(`Extension "${input.pluginId}" may only use http(s) URLs`);
        if (url.username || url.password) throw new ExtensionNetworkError(`Extension "${input.pluginId}" may not put credentials in a URL`);
        if (!hostAllowed(url.hostname, input.allowedHosts)) throw new ExtensionNetworkError(`Extension "${input.pluginId}" may not reach "${url.hostname}": its manifest does not list that host`);
    };
    return (async (target: Parameters<FetchFn>[0], init?: Parameters<FetchFn>[1]) => {
        let url = new URL(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url);
        let method = (init?.method ?? (typeof target === 'object' && 'method' in target ? (target as Request).method : 'GET')).toUpperCase();
        let body = init?.body;
        const timeout = AbortSignal.timeout(EXTENSION_FETCH_TIMEOUT_MS);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            check(url);
            const response = await base(url.href, { ...init, method, body, signal, redirect: 'manual' });
            const location = response.headers.get('location');
            if (response.status < 300 || response.status >= 400 || !location || init?.redirect === 'manual') return response;
            if (init?.redirect === 'error') throw new ExtensionNetworkError('The request was redirected');
            url = new URL(location, url);
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
                method = 'GET';
                body = undefined;
            }
        }
        throw new ExtensionNetworkError('Too many redirects');
    }) as FetchFn;
}
