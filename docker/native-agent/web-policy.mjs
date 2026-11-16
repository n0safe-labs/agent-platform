// Which parts of the web the agent may reach. Complements env-policy.mjs (registered test environments + localhost sandbox).
//   AGENT_WEB_MODE   off (default) | allowlist | public
//   AGENT_WEB_HOSTS  comma list. allowlist: only these hosts and their subdomains (an entry may be "host:port" to also open
//                    that port). public: ignored.
//   AGENT_SEARCH_URL operator-configured SearXNG base URL; reachable by web_search only, for that exact origin.
//
// Public mode refuses loopback, private, CGNAT, link-local (cloud metadata), unique-local, unspecified, multicast and reserved
// addresses (IPv4-mapped / NAT64 / 6to4 IPv6 forms included), internal-looking names and bare single-label hosts, both as
// literals and after DNS resolution.
//
// DNS REBINDING, honestly: `checkWebUrl` resolves the name and the caller then connects, so a hostile DNS server could answer
// a public address to the check and a private one to the connection. What we do about it:
//   - web_fetch goes through `createPinnedFetch`, which does the resolve + check INSIDE the socket's `lookup` hook: the address
//     that passed the check is the address that is connected to (TLS servername and Host header stay the hostname). That closes
//     the window for web_fetch. Every redirect hop is checked and pinned again.
//   - Chromium (browser tools) resolves names itself and cannot be pinned from here. Each request is checked by re-resolving
//     in the route handler, which narrows but does NOT close the window. WebSocket traffic is not routed either.
//     Treat the browser in public mode as best-effort; the container's network policy is the real boundary.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { checkRequest, parseWebUrl } from './env-policy.mjs';

export const WEB_MODES = ['off', 'allowlist', 'public'];
export const STANDARD_PORTS = new Set([80, 443, 8080, 8443]);
const READ_METHODS = new Set(['GET', 'HEAD']);

/** AGENT_WEB_MODE etc. -> { mode, hosts, searchUrl }. Anything unknown means "off". Never throws. */
export function readWebConfig(env = process.env) {
    const raw = String(env.AGENT_WEB_MODE ?? '').trim().toLowerCase();
    const mode = WEB_MODES.includes(raw) ? raw : 'off';
    const search = parseWebUrl(env.AGENT_SEARCH_URL);
    return { mode, hosts: parseWebHosts(env.AGENT_WEB_HOSTS), searchUrl: search ? search.href : '' };
}

/** "Docs.Example.com, *.api.dev, host:8081" -> [{host, port}] (port null when none). */
export function parseWebHosts(raw) {
    const out = [];
    for (const piece of String(raw ?? '').split(',')) {
        const entry = piece.trim().toLowerCase().replace(/^\*?\.+/, '').replace(/\.+$/, '');
        const match = /^([a-z0-9._-]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?$/.exec(entry);
        if (!match) continue;
        const port = match[2] ? Number(match[2]) : null;
        if (port !== null && (port < 1 || port > 65535)) continue;
        out.push({ host: match[1], port });
    }
    return out;
}

// ---- addresses -------------------------------------------------------------------------------------------------------

function parseIPv4(text) {
    const parts = String(text).split('.');
    if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null;
    const numbers = parts.map(Number);
    return numbers.every((n) => n <= 255) ? numbers : null;
}

/** An IPv6 address as 8 sixteen-bit groups, or null. Accepts "::", "::ffff:1.2.3.4" and zone-less text. */
function parseIPv6(text) {
    let value = String(text).replace(/^\[|\]$/g, '').toLowerCase();
    if (value.includes('%')) value = value.slice(0, value.indexOf('%'));
    if (!value.includes(':')) return null;
    const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(value);
    if (dotted) {
        const v4 = parseIPv4(dotted[1]);
        if (!v4) return null;
        value = `${value.slice(0, -dotted[1].length)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
    }
    const halves = value.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    if (halves.length === 1 && head.length !== 8) return null;
    if (halves.length === 2 && head.length + tail.length > 7) return null;
    const groups = halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
    if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
    return groups.map((group) => parseInt(group, 16));
}

function blockedIPv4([a, b, c]) {
    return a === 0 // "this" network, unspecified
        || a === 10
        || a === 127
        || (a === 100 && b >= 64 && b <= 127) // CGNAT
        || (a === 169 && b === 254) // link-local, cloud metadata
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168)
        || (a === 192 && b === 0 && c === 0) // IETF protocol assignments
        || (a === 198 && (b === 18 || b === 19)) // benchmarking
        || a >= 224; // multicast, reserved, broadcast
}

/** Is this IP literal one the public web check must refuse? Unparseable text counts as blocked. */
export function isBlockedAddress(address) {
    const text = String(address ?? '').replace(/^\[|\]$/g, '');
    const v4 = parseIPv4(text);
    if (v4) return blockedIPv4(v4);
    const g = parseIPv6(text);
    if (!g) return true;
    const embedded = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
    if (g.every((x) => x === 0)) return true; // ::
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return blockedIPv4(embedded(g[6], g[7])); // ::ffff:a.b.c.d
    if (g.slice(0, 6).every((x) => x === 0)) return true; // IPv4-compatible (deprecated) ::a.b.c.d
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return blockedIPv4(embedded(g[6], g[7])); // NAT64
    if (g[0] === 0x2002) return blockedIPv4(embedded(g[1], g[2])); // 6to4
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
}

function isLinkLocal(address) {
    const text = String(address ?? '').replace(/^\[|\]$/g, '');
    const v4 = parseIPv4(text);
    if (v4) return v4[0] === 169 && v4[1] === 254;
    const g = parseIPv6(text);
    return Boolean(g && (g[0] & 0xffc0) === 0xfe80);
}

export const isLinkLocalAddress = isLinkLocal;

/** Cloud metadata services (AWS, GCP, ECS, Alibaba...). Never reachable, not even from an allowed host list. */
export function isMetadataAddress(address) {
    const text = String(address ?? '').replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
    if (text === 'metadata.google.internal') return true;
    const v4 = parseIPv4(text);
    if (v4) return (v4[0] === 169 && v4[1] === 254) || (v4[0] === 100 && v4[1] === 100 && v4[2] === 100 && v4[3] === 200);
    const g = parseIPv6(text);
    if (!g) return false;
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isMetadataAddress([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.'));
    return g[0] === 0xfd00 && g[1] === 0x0ec2; // fd00:ec2::/96 (GCP, EKS pod identity)
}

/** Names that point inside the machine or the cluster, and bare single-label hosts ("intranet", "db"). */
export function isInternalHostname(hostname) {
    const host = String(hostname ?? '').toLowerCase().replace(/\.+$/, '');
    if (!host) return true;
    if (net.isIP(host.replace(/^\[|\]$/g, '')) || host.startsWith('[')) return false; // literals are judged by address
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
    if (host === 'host.docker.internal') return true;
    return !host.includes('.');
}

export async function defaultResolve(host) {
    const found = await dns.promises.lookup(host, { all: true });
    return found.map((entry) => entry.address);
}

// ---- the policy ------------------------------------------------------------------------------------------------------

/**
 * May this URL be fetched from the web (not a registered environment: see checkAccess)?
 * @param {string} url
 * @param {{mode?: string, hosts?: {host: string, port: number|null}[] | string, resolve?: (host: string) => Promise<string[]>}} options
 * @returns {Promise<{ok: true, host: string, mode: string} | {ok: false, reason: string}>}
 */
export async function checkWebUrl(url, { mode = 'off', hosts = [], resolve = defaultResolve } = {}) {
    if (mode !== 'allowlist' && mode !== 'public') return { ok: false, reason: 'Web access is off for this run.' };
    let parsed;
    try {
        parsed = new URL(String(url ?? '').trim());
    } catch {
        return { ok: false, reason: 'Invalid URL.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, reason: `Only http and https URLs are allowed, not ${parsed.protocol}` };
    if (parsed.username || parsed.password) return { ok: false, reason: 'URLs with credentials (user:pass@host) are not allowed.' };
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host) return { ok: false, reason: 'Invalid URL: no host.' };
    const list = typeof hosts === 'string' ? parseWebHosts(hosts) : hosts;

    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    const matches = (entry) => host === entry.host || host.endsWith(`.${entry.host}`);

    if (mode === 'allowlist') {
        const entries = list.filter(matches);
        if (!entries.length) return { ok: false, reason: `${host} is not in the list of hosts the agent may reach.` };
        if (!STANDARD_PORTS.has(port) && !entries.some((entry) => entry.port === port)) return { ok: false, reason: `Port ${port} is not allowed for ${host}.` };
        // The operator named these hosts, so private names are theirs to allow; link-local and metadata never are.
        if (isLinkLocal(host.replace(/^\[|\]$/g, '')) || isMetadataAddress(host)) return { ok: false, reason: 'Link-local and cloud metadata addresses are never allowed.' };
        return { ok: true, host, mode };
    }

    // public
    if (!STANDARD_PORTS.has(port)) return { ok: false, reason: `Port ${port} is not allowed (only 80, 443, 8080 and 8443).` };
    const literal = host.replace(/^\[|\]$/g, '');
    if (net.isIP(literal)) {
        return isBlockedAddress(literal) ? { ok: false, reason: `${literal} is a private, local or reserved address.` } : { ok: true, host, mode };
    }
    if (isInternalHostname(host)) return { ok: false, reason: `${host} is an internal or single-label host name.` };
    let addresses;
    try {
        addresses = await resolve(host);
    } catch (error) {
        return { ok: false, reason: `Could not resolve ${host} (${error?.code ?? 'lookup failed'}).` };
    }
    if (!Array.isArray(addresses) || !addresses.length) return { ok: false, reason: `Could not resolve ${host}.` };
    const bad = addresses.find((address) => isBlockedAddress(address));
    if (bad) return { ok: false, reason: `${host} resolves to a private, local or reserved address (${bad}).` };
    return { ok: true, host, mode };
}

/**
 * The one check every network tool uses: registered environments (and, when `sandbox`, localhost) as env-policy decides,
 * otherwise the web policy for read-only methods. Redirect hops and browser sub-requests call it again each time.
 * @returns {Promise<{ok: true, via: 'environment'|'sandbox'|'web', pin: boolean} | {ok: false, reason: string}>} pin: connect to a vetted address
 */
export async function checkAccess({ url, method = 'GET', environments = [], sandbox = false, web = {}, resolve } = {}) {
    const verdict = checkRequest({ environments, method, url });
    if (verdict.ok && (verdict.environment !== 'sandbox' || sandbox)) {
        return { ok: true, via: verdict.environment === 'sandbox' ? 'sandbox' : 'environment', pin: false };
    }
    const mode = web.mode ?? 'off';
    if (mode === 'off') return verdict.ok ? { ok: false, reason: 'localhost is only reachable by the testing tools.' } : verdict;
    if (!READ_METHODS.has(String(method || 'GET').toUpperCase())) return { ok: false, reason: `Only GET and HEAD are allowed on the web, not ${String(method).toUpperCase()}.` };
    const web_ = await checkWebUrl(url, { mode, hosts: web.hosts ?? [], resolve });
    return web_.ok ? { ok: true, via: 'web', pin: mode === 'public' } : web_;
}

// ---- a fetch that connects to the vetted address ---------------------------------------------------------------------

/**
 * A fetch-like function (GET/HEAD, no redirects, no body) whose socket `lookup` resolves the name, refuses blocked addresses and
 * connects to the address that passed. Sends no cookies or credentials. `isBlocked` and `resolve` are injectable for tests.
 */
export function createPinnedFetch({ resolve = defaultResolve, isBlocked = isBlockedAddress } = {}) {
    return function pinnedFetch(url, { method = 'GET', headers = {}, signal } = {}) {
        return new Promise((resolveFetch, reject) => {
            let target;
            try {
                target = new URL(url);
            } catch (error) {
                return reject(error);
            }
            const literal = target.hostname.replace(/^\[|\]$/g, '');
            const blockedError = (what) => Object.assign(new Error(`blocked address ${what}`), { code: 'EBLOCKED' });
            if (net.isIP(literal) && isBlocked(literal)) return reject(blockedError(literal));
            const lookup = (hostname, options, callback) => {
                if (typeof options === 'function') { callback = options; options = {}; }
                Promise.resolve(resolve(hostname)).then((addresses) => {
                    const bad = addresses.find((address) => isBlocked(address));
                    if (bad) return callback(blockedError(bad));
                    if (!addresses.length) return callback(Object.assign(new Error('no address'), { code: 'ENOTFOUND' }));
                    const entries = addresses.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
                    return options?.all ? callback(null, entries) : callback(null, entries[0].address, entries[0].family);
                }, (error) => callback(error));
            };
            const lib = target.protocol === 'https:' ? https : http;
            const request = lib.request(target, {
                method,
                lookup,
                signal,
                agent: false,
                headers: { 'accept-encoding': 'gzip, deflate, br', ...headers },
            }, (incoming) => {
                const encoding = String(incoming.headers['content-encoding'] ?? '').toLowerCase();
                let stream = incoming;
                if (encoding === 'gzip') stream = incoming.pipe(zlib.createGunzip());
                else if (encoding === 'deflate') stream = incoming.pipe(zlib.createInflate());
                else if (encoding === 'br') stream = incoming.pipe(zlib.createBrotliDecompress());
                const out = new Headers();
                for (const [key, value] of Object.entries(incoming.headers)) {
                    if (encoding && ['content-encoding', 'content-length'].includes(key)) continue;
                    for (const item of Array.isArray(value) ? value : [value]) out.append(key, String(item));
                }
                const status = incoming.statusCode ?? 0;
                const empty = [101, 204, 205, 304].includes(status) || method === 'HEAD';
                if (empty) incoming.resume();
                stream.on('error', () => {});
                resolveFetch(new Response(empty ? null : Readable.toWeb(stream), { status, statusText: incoming.statusMessage ?? '', headers: out }));
            });
            request.on('error', reject);
            request.end();
        });
    };
}
