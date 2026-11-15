/**
 * Egress allowlist evaluator for tool network access.
 *
 * Rules are `[scheme://]host[:port][/path/*]`, with `*.example.com` matching
 * subdomains (not the apex). Scheme defaults to `https`, so an allow rule can
 * never be silently satisfied by a plaintext URL: `https` rules match only
 * `https`, and `http` must be written explicitly.
 */

export type EgressScheme = 'http' | 'https';

export interface EgressRule {
    /** Lowercase host without wildcard prefix. */
    host: string;
    scheme: EgressScheme;
    port: number;
    /** Path prefix, or '' for any path. */
    pathPrefix: string;
    wildcardSubdomains: boolean;
    /** True when the rule ended with `*`, meaning raw prefix rather than segment match. */
    rawPrefix: boolean;
    source: string;
}

export interface EgressDecision {
    allowed: boolean;
    reason: string;
    rule?: string;
}

const DEFAULT_PORT: Record<EgressScheme, number> = { http: 80, https: 443 };
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function parseEgressRule(input: string): EgressRule {
    const source = typeof input === 'string' ? input.trim() : '';
    if (source.length === 0) throw new Error('egress rule must not be empty');

    let rest = source;
    let scheme: EgressScheme = 'https';

    const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest);
    if (schemeMatch) {
        const name = schemeMatch[1].toLowerCase();
        if (name !== 'http' && name !== 'https') {
            throw new Error(`unsupported egress rule scheme: ${name}`);
        }
        scheme = name;
        rest = rest.slice(schemeMatch[0].length);
    }

    if (rest.includes('@')) throw new Error('egress rule must not contain credentials');

    const slashIndex = rest.indexOf('/');
    const authority = slashIndex === -1 ? rest : rest.slice(0, slashIndex);
    let pathPart = slashIndex === -1 ? '' : rest.slice(slashIndex);
    if (authority.length === 0) throw new Error(`egress rule has no host: ${source}`);

    let host = authority;
    let port = DEFAULT_PORT[scheme];
    const colonIndex = authority.lastIndexOf(':');
    if (colonIndex !== -1) {
        if (authority.slice(0, colonIndex).includes(':')) {
            throw new Error('IPv6 egress rules are not supported');
        }
        const portText = authority.slice(colonIndex + 1);
        if (!/^\d{1,5}$/.test(portText)) throw new Error(`invalid egress rule port: ${portText}`);
        port = Number(portText);
        host = authority.slice(0, colonIndex);
    }
    if (port < 1 || port > 65535) throw new Error(`egress rule port out of range: ${port}`);

    let wildcardSubdomains = false;
    if (host.startsWith('*.')) {
        wildcardSubdomains = true;
        host = host.slice(2);
    }
    host = host.toLowerCase();
    if (!HOST_PATTERN.test(host)) throw new Error(`invalid egress rule host: ${host}`);

    const queryIndex = pathPart.search(/[?#]/);
    if (queryIndex !== -1) pathPart = pathPart.slice(0, queryIndex);

    let rawPrefix = false;
    if (pathPart.endsWith('*')) {
        rawPrefix = true;
        pathPart = pathPart.slice(0, -1);
    }
    let pathPrefix = pathPart;
    if (pathPrefix.length > 0 && !pathPrefix.startsWith('/')) pathPrefix = `/${pathPrefix}`;

    return { host, scheme, port, pathPrefix, wildcardSubdomains, rawPrefix, source };
}

export function evaluateEgress(rawUrl: string, rules: readonly (EgressRule | string)[]): EgressDecision {
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return { allowed: false, reason: 'malformed-url' };
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { allowed: false, reason: `scheme-not-allowed:${url.protocol.replace(':', '')}` };
    }
    if (url.username.length > 0 || url.password.length > 0) {
        return { allowed: false, reason: 'credentials-in-url' };
    }

    const scheme = url.protocol.slice(0, -1) as EgressScheme;
    const host = url.hostname.toLowerCase();
    if (host.length === 0) return { allowed: false, reason: 'missing-host' };
    const port = url.port.length > 0 ? Number(url.port) : DEFAULT_PORT[scheme];
    const path = url.pathname.length > 0 ? url.pathname : '/';

    for (const candidate of rules) {
        const rule = typeof candidate === 'string' ? parseEgressRule(candidate) : candidate;
        // Exact scheme equality: an https rule must not authorize http.
        if (rule.scheme !== scheme) continue;
        if (rule.port !== port) continue;
        if (!hostMatches(host, rule)) continue;
        if (!pathMatches(path, rule)) continue;
        return { allowed: true, reason: 'allowed', rule: rule.source };
    }

    return { allowed: false, reason: 'no-matching-rule' };
}

function hostMatches(host: string, rule: EgressRule): boolean {
    if (rule.wildcardSubdomains) return host.endsWith(`.${rule.host}`);
    return host === rule.host;
}

function pathMatches(path: string, rule: EgressRule): boolean {
    if (rule.pathPrefix.length === 0) return true;
    if (rule.rawPrefix) return path.startsWith(rule.pathPrefix);
    const boundary = rule.pathPrefix.endsWith('/') ? rule.pathPrefix : `${rule.pathPrefix}/`;
    return path === rule.pathPrefix || path.startsWith(boundary);
}
