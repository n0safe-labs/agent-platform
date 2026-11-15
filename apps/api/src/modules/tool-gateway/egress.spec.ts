import { describe, expect, it } from 'vitest';
import { ToolEgressGuard } from './egress';

describe('ToolEgressGuard', () => {
    it('allows exact https hosts and paths', () => {
        const guard = new ToolEgressGuard(['https://api.example.com/v1/*']);
        expect(guard.check('https://api.example.com/v1/repos')).toMatchObject({
            allowed: true,
            rule: 'https://api.example.com/v1/*',
        });
        expect(guard.check('https://api.example.com/v2/repos')).toMatchObject({ allowed: false, reason: 'no-matching-rule' });
    });

    it('does not let https rules authorize http', () => {
        const guard = new ToolEgressGuard(['https://api.example.com/*']);
        expect(guard.check('http://api.example.com/x')).toMatchObject({ allowed: false });
    });

    it('supports wildcard subdomains and explicit ports', () => {
        const guard = new ToolEgressGuard(['https://*.example.com/*', 'http://api.local.test:8080/health']);
        expect(guard.check('https://a.example.com/x').allowed).toBe(true);
        expect(guard.check('https://example.com/x').allowed).toBe(false);
        expect(guard.check('http://api.local.test:8080/health').allowed).toBe(true);
        expect(guard.check('http://api.local.test:8081/health').allowed).toBe(false);
    });

    it('applies deny rules before allow rules', () => {
        const guard = new ToolEgressGuard(['https://*.example.com/*'], { deny: ['https://secrets.example.com/*'] });
        expect(guard.check('https://secrets.example.com/x')).toEqual({
            allowed: false,
            reason: 'denied-by-deny-rule',
            rule: 'https://secrets.example.com/*',
        });
        expect(guard.check('https://api.example.com/x').allowed).toBe(true);
    });

    it('rejects malformed URLs, credentials and invalid rules', () => {
        const guard = new ToolEgressGuard(['https://api.example.com/*']);
        expect(guard.check('not-a-url')).toMatchObject({ allowed: false, reason: 'malformed-url' });
        expect(guard.check('https://user:pass@api.example.com/x')).toMatchObject({
            allowed: false,
            reason: 'credentials-in-url',
        });
        expect(() => new ToolEgressGuard(['ftp://api.example.com/*'])).toThrow(/scheme/);
        expect(() => new ToolEgressGuard([''])).toThrow(/empty/);
    });
});
