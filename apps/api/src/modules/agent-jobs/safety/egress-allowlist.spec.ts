import { describe, expect, it } from 'vitest';
import { evaluateEgress, parseEgressRule } from './egress-allowlist';

describe('parseEgressRule', () => {
    it('parses host, scheme, port, path and wildcards', () => {
        expect(parseEgressRule('api.example.com')).toMatchObject({
            host: 'api.example.com',
            scheme: 'https',
            port: 443,
            pathPrefix: '',
            wildcardSubdomains: false,
            rawPrefix: false,
        });
        expect(parseEgressRule('https://api.example.com:8443/v1/*')).toMatchObject({
            scheme: 'https',
            port: 8443,
            pathPrefix: '/v1/',
            rawPrefix: true,
        });
        expect(parseEgressRule('http://127.0.0.1:8080')).toMatchObject({ scheme: 'http', port: 8080, host: '127.0.0.1' });
        expect(parseEgressRule('*.example.com')).toMatchObject({ host: 'example.com', wildcardSubdomains: true, port: 443 });
        expect(parseEgressRule('example.com/api?x=1')).toMatchObject({ pathPrefix: '/api', rawPrefix: false });
    });

    it('rejects invalid rules', () => {
        expect(() => parseEgressRule('   ')).toThrow();
        expect(() => parseEgressRule('ftp://example.com')).toThrow(/scheme/);
        expect(() => parseEgressRule('https://')).toThrow();
        expect(() => parseEgressRule('example.com:0')).toThrow(/port/);
        expect(() => parseEgressRule('example.com:abc')).toThrow(/port/);
        expect(() => parseEgressRule('user@example.com')).toThrow(/credentials/);
        expect(() => parseEgressRule('*')).toThrow();
        expect(() => parseEgressRule('[::1]:443')).toThrow(/IPv6/);
    });
});

describe('evaluateEgress', () => {
    const rules = ['api.example.com', '*.cdn.example.com', 'http://plain.example.com', 'files.example.com:8443/data', 'raw.example.com/prefix*'];

    it('allows an exact https host and reports the matched rule', () => {
        expect(evaluateEgress('https://api.example.com/v1/things?x=1', rules)).toEqual({
            allowed: true,
            reason: 'allowed',
            rule: 'api.example.com',
        });
    });

    it('allows wildcard subdomains but not the apex', () => {
        expect(evaluateEgress('https://a.cdn.example.com/x', rules).allowed).toBe(true);
        expect(evaluateEgress('https://a.b.cdn.example.com/x', rules).allowed).toBe(true);
        expect(evaluateEgress('https://cdn.example.com/x', rules).allowed).toBe(false);
        expect(evaluateEgress('https://evilcdn.example.com/x', rules).allowed).toBe(false);
    });

    it('never downgrades https rules to http and requires an explicit http rule', () => {
        expect(evaluateEgress('http://api.example.com/x', rules)).toEqual({ allowed: false, reason: 'no-matching-rule' });
        expect(evaluateEgress('http://plain.example.com/x', rules).allowed).toBe(true);
        expect(evaluateEgress('https://plain.example.com/x', rules).allowed).toBe(false);
    });

    it('enforces ports and path boundaries', () => {
        expect(evaluateEgress('https://api.example.com:8443/x', rules).allowed).toBe(false);
        expect(evaluateEgress('https://files.example.com:8443/data/report.csv', rules).allowed).toBe(true);
        expect(evaluateEgress('https://files.example.com:8443/database/x', rules).allowed).toBe(false);
        expect(evaluateEgress('https://raw.example.com/prefix-thing', rules).allowed).toBe(true);
    });

    it('denies credentials, weird schemes, malformed URLs and non-allowlisted hosts', () => {
        expect(evaluateEgress('https://user:pass@api.example.com/x', rules)).toEqual({ allowed: false, reason: 'credentials-in-url' });
        expect(evaluateEgress('ftp://api.example.com/x', rules)).toEqual({ allowed: false, reason: 'scheme-not-allowed:ftp' });
        expect(evaluateEgress('not a url', rules)).toEqual({ allowed: false, reason: 'malformed-url' });
        expect(evaluateEgress('https://other.example.com/x', rules)).toEqual({ allowed: false, reason: 'no-matching-rule' });
        expect(evaluateEgress('https://api.example.com/x', [])).toEqual({ allowed: false, reason: 'no-matching-rule' });
    });
});
