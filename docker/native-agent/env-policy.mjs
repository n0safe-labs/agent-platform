// Which environments the agent may touch while testing, and how. Pure: no I/O, never throws.
// The operator describes the environments in AGENT_TEST_ENVS (a JSON array); the agent's own sandbox (loopback) is always open.
// An environment's kind is any short label (`staging`, `qa-eu`, `customer-demo`); only `production` and `protected: true` make it read-only for good.
export const ENV_KINDS = ['production', 'staging', 'preview', 'local', 'other'];
const KIND_LABEL = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const MAX_ENDPOINTS = 20;
const SAFE_METHODS = new Set(['GET', 'HEAD']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A parsed http(s) URL without credentials, or null. */
export function parseWebUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    let url;
    try {
        url = new URL(value.trim());
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url;
}

export function isLoopback(url) {
    return LOOPBACK_HOSTS.has(url.hostname);
}

/** AGENT_TEST_ENVS -> the valid environments. Bad JSON or bad entries are dropped. */
export function parseEnvironments(raw) {
    let list;
    try {
        list = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
        return [];
    }
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const base = parseWebUrl(entry.baseUrl);
        if (!name || typeof entry.kind !== 'string' || !KIND_LABEL.test(entry.kind) || !base) continue;
        const api = entry.apiUrl === undefined || entry.apiUrl === null || entry.apiUrl === '' ? null : parseWebUrl(entry.apiUrl);
        if (entry.apiUrl && !api) continue;
        // More places to reach it: an entry that is not a plain http(s) address is dropped, never the whole environment.
        const endpoints = [];
        if (Array.isArray(entry.endpoints)) {
            for (const endpoint of entry.endpoints.slice(0, MAX_ENDPOINTS)) {
                if (!endpoint || typeof endpoint !== 'object') continue;
                const url = parseWebUrl(endpoint.url);
                if (!url) continue;
                endpoints.push({ name: typeof endpoint.name === 'string' ? endpoint.name.trim().slice(0, 40) : '', url: url.href, type: typeof endpoint.type === 'string' && endpoint.type.trim() ? endpoint.type.trim().slice(0, 30) : 'web' });
            }
        }
        out.push({ name, kind: entry.kind, baseUrl: base.href, ...(api ? { apiUrl: api.href } : {}), ...(endpoints.length ? { endpoints } : {}), writes: entry.writes === true && entry.protected !== true, ...(entry.protected === true ? { protected: true } : {}) });
    }
    return out;
}

/** Whether the testing tools are offered, and for which environments (AGENT_TESTING=1 alone means loopback only). */
export function readTestingConfig(env = process.env) {
    const environments = parseEnvironments(env.AGENT_TEST_ENVS);
    return { environments, enabled: environments.length > 0 || env.AGENT_TESTING === '1' };
}

/**
 * May this request be sent? Origins are compared as parsed origins, never as strings, so "https://app.example.com.evil.io"
 * does not match "https://app.example.com". When several environments share an origin the strictest one decides.
 * @returns {{ok: true, environment: string} | {ok: false, reason: string}} environment is the environment's name, or 'sandbox'
 */
export function checkRequest({ environments = [], method = 'GET', url } = {}) {
    const verb = String(method || 'GET').toUpperCase();
    if (!/^[A-Z]{3,10}$/.test(verb)) return { ok: false, reason: `Invalid HTTP method "${String(method).slice(0, 20)}".` };
    let parsed;
    try {
        parsed = new URL(String(url ?? ''));
    } catch {
        return { ok: false, reason: 'Invalid URL.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, reason: `Only http and https URLs are allowed, not ${parsed.protocol}` };
    if (parsed.username || parsed.password) return { ok: false, reason: 'URLs with credentials (user:pass@host) are not allowed; send an Authorization header instead.' };
    if (isLoopback(parsed)) return { ok: true, environment: 'sandbox' };

    const matches = environments.filter((environment) => [environment.baseUrl, environment.apiUrl, ...(Array.isArray(environment.endpoints) ? environment.endpoints.map((endpoint) => endpoint?.url) : [])].some((candidate) => {
        const allowed = parseWebUrl(candidate);
        return allowed && allowed.origin === parsed.origin;
    }));
    if (!matches.length) return { ok: false, reason: `${parsed.origin} is not one of the environments you may test, nor the local sandbox (localhost).` };

    const safe = SAFE_METHODS.has(verb);
    const blocked = matches.find((environment) => !safe && (environment.kind === 'production' || environment.protected === true || environment.writes !== true));
    if (blocked) {
        return {
            ok: false,
            reason: blocked.kind === 'production' || blocked.protected === true
                ? `${blocked.name} is ${blocked.kind === 'production' ? 'production' : 'protected'}: only GET and HEAD are allowed, not ${verb}.`
                : `${blocked.name} does not allow writes: only GET and HEAD are allowed, not ${verb}.`,
        };
    }
    return { ok: true, environment: matches[0].name };
}
