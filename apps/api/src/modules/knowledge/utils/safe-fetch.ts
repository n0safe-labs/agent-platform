import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * A fetcher for URLs a person typed in (a website to index). The server must never be turned into a way to reach its own
 * network: only http(s), no credentials in the URL, no host that is or resolves to a loopback, private, link-local,
 * metadata or unique-local address, and every redirect hop is checked again.
 *
 * ponytail: the address is checked, then the request is made by hostname, so a DNS answer that changes between the two
 * (rebinding) is not caught. Closing it needs a connection pinned to the checked address (an undici Agent with a custom
 * `lookup`); the checks here already stop every static case, and the redirect re-check stops the usual trick.
 */
export class UnsafeUrlError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UnsafeUrlError';
    }
}

export type Resolver = (hostname: string) => Promise<string[]>;
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export const defaultResolver: Resolver = async (hostname) => (await lookup(hostname, { all: true })).map((entry) => entry.address);

function ipv4Parts(ip: string): number[] | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
    return numbers.some((n) => !Number.isInteger(n) || n > 255) ? null : numbers;
}

function blockedIpv4([a, b, c]: number[]): boolean {
    return (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 0 && c === 0) ||
        (a === 192 && b === 168) ||
        (a === 198 && (b === 18 || b === 19)) ||
        a >= 224
    );
}

/** Eight 16-bit groups of an IPv6 address (handles `::` and a trailing dotted IPv4), or null when malformed. */
function ipv6Groups(ip: string): number[] | null {
    let text = ip.toLowerCase();
    const zone = text.indexOf('%');
    if (zone >= 0) text = text.slice(0, zone);
    const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (dotted) {
        const v4 = ipv4Parts(dotted[1]);
        if (!v4) return null;
        text = `${text.slice(0, -dotted[1].length)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
    }
    const halves = text.split('::');
    if (halves.length > 2) return null;
    const parse = (part: string): number[] | null => {
        if (!part) return [];
        const groups = part.split(':').map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN));
        return groups.some((n) => Number.isNaN(n)) ? null : groups;
    };
    const head = parse(halves[0]);
    const rest = halves.length === 2 ? parse(halves[1]) : [];
    if (!head || !rest) return null;
    if (halves.length === 1) return head.length === 8 ? head : null;
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null;
    return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

/** True for an address the server must not call. Unparseable addresses count as blocked. */
export function isBlockedAddress(address: string): boolean {
    const ip = address.replace(/^\[|\]$/g, '');
    const kind = isIP(ip);
    if (kind === 4) {
        const parts = ipv4Parts(ip);
        return !parts || blockedIpv4(parts);
    }
    if (kind === 6) {
        const g = ipv6Groups(ip);
        if (!g) return true;
        if (g.every((x) => x === 0)) return true; // ::
        if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
        if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
        if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local (includes fd00:ec2::254)
        if ((g[0] & 0xff00) === 0xff00) return true; // multicast
        const embedded = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
        if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return blockedIpv4(embedded); // ::ffff:a.b.c.d
        if (g.slice(0, 6).every((x) => x === 0)) return true; // deprecated IPv4-compatible
        if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return blockedIpv4(embedded); // 64:ff9b::/96 NAT64
        if (g[0] === 0x2002) return blockedIpv4([g[1] >> 8, g[1] & 255, g[2] >> 8]); // 6to4
        return false;
    }
    return true;
}

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/i;

/** Parses and checks everything about a URL that needs no network. Throws UnsafeUrlError. */
export function parseSafeUrl(raw: string): URL {
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        throw new UnsafeUrlError(`"${raw.slice(0, 80)}" is not a valid URL`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UnsafeUrlError('Only http and https URLs can be indexed');
    if (url.username || url.password) throw new UnsafeUrlError('URLs with credentials are not allowed');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!host) throw new UnsafeUrlError('The URL has no host');
    if (BLOCKED_NAMES.test(host)) throw new UnsafeUrlError(`The host "${host}" is not allowed`);
    if (isIP(host) && isBlockedAddress(host)) throw new UnsafeUrlError(`The address ${host} is private or reserved`);
    return url;
}

/** Throws when the host is or resolves to a blocked address. */
export async function assertPublicHost(url: URL, resolver: Resolver = defaultResolver): Promise<void> {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host)) {
        if (isBlockedAddress(host)) throw new UnsafeUrlError(`The address ${host} is private or reserved`);
        return;
    }
    let addresses: string[];
    try {
        addresses = await resolver(host);
    } catch {
        throw new UnsafeUrlError(`The host "${host}" could not be resolved`);
    }
    if (!addresses.length) throw new UnsafeUrlError(`The host "${host}" could not be resolved`);
    if (addresses.some(isBlockedAddress)) throw new UnsafeUrlError(`The host "${host}" resolves to a private or reserved address`);
}

export const DEFAULT_ACCEPT = ['text/html', 'text/plain', 'text/markdown', 'application/xhtml+xml'] as const;

export interface SafeFetchOptions {
    fetchImpl?: FetchLike;
    resolver?: Resolver;
    /** Whole request, redirects included. */
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    accept?: readonly string[];
}

export interface SafeFetchResult {
    /** Where the content really came from, after redirects. */
    url: string;
    status: number;
    contentType: string;
    body: string;
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);

async function readCapped(response: Response, maxBytes: number): Promise<string> {
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > maxBytes) throw new UnsafeUrlError(`The page is larger than ${Math.round(maxBytes / 1024 / 1024)}MB`);
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new UnsafeUrlError(`The page is larger than ${Math.round(maxBytes / 1024 / 1024)}MB`);
        }
        chunks.push(value);
    }
    return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

/** GET a public page. Throws UnsafeUrlError for anything the policy refuses, Error for network trouble. */
export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
    const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
    const resolver = options.resolver ?? defaultResolver;
    const maxRedirects = options.maxRedirects ?? 4;
    const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
    const accept = options.accept ?? DEFAULT_ACCEPT;
    const signal = AbortSignal.timeout(options.timeoutMs ?? 15_000);

    let url = parseSafeUrl(rawUrl);
    for (let hop = 0; hop <= maxRedirects; hop++) {
        await assertPublicHost(url, resolver);
        const response = await fetchImpl(url.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal,
            headers: { accept: accept.join(', '), 'user-agent': 'agent-platform-knowledge/1.0' },
        });
        if (REDIRECT.has(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel().catch(() => undefined);
            if (!location) throw new UnsafeUrlError('A redirect had no destination');
            // Every hop is a new URL with its own checks (scheme, credentials, host).
            let next: string;
            try {
                next = new URL(location, url).toString();
            } catch {
                throw new UnsafeUrlError('A redirect had an invalid destination');
            }
            url = parseSafeUrl(next);
            continue;
        }
        if (response.status < 200 || response.status >= 300) {
            await response.body?.cancel().catch(() => undefined);
            throw new Error(`HTTP ${response.status}`);
        }
        const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        if (!accept.includes(contentType)) {
            await response.body?.cancel().catch(() => undefined);
            throw new UnsafeUrlError(`Unsupported content type "${contentType || 'unknown'}"`);
        }
        return { url: url.toString(), status: response.status, contentType, body: await readCapped(response, maxBytes) };
    }
    throw new UnsafeUrlError(`Too many redirects (more than ${maxRedirects})`);
}
