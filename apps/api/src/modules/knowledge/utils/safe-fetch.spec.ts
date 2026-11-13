import { describe, expect, it } from 'vitest';
import { assertPublicHost, isBlockedAddress, parseSafeUrl, safeFetch, UnsafeUrlError, type FetchLike, type Resolver } from './safe-fetch';

const publicResolver: Resolver = async () => ['93.184.216.34'];
const page = (body: string, type = 'text/html; charset=utf-8', status = 200) => new Response(body, { status, headers: { 'content-type': type } });
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

describe('isBlockedAddress', () => {
    it.each([
        '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1',
        '::1', '::', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', 'ff02::1', 'not-an-ip',
    ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));

    it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:8.8.8.8'])('allows %s', (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe('parseSafeUrl', () => {
    it('accepts public http(s) URLs', () => {
        expect(parseSafeUrl('https://docs.example.com/a?b=1').hostname).toBe('docs.example.com');
    });
    it('refuses other schemes, credentials and local names', () => {
        for (const bad of ['file:///etc/passwd', 'ftp://example.com', 'javascript:alert(1)', 'https://user:pw@example.com', 'http://localhost:3000', 'http://app.localhost', 'http://db.internal', 'http://[::1]/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://169.254.169.254/latest', 'nonsense']) {
            expect(() => parseSafeUrl(bad), bad).toThrow(UnsafeUrlError);
        }
    });
});

describe('assertPublicHost', () => {
    it('refuses a name that resolves to a private address, even if only one answer is', async () => {
        const mixed: Resolver = async () => ['93.184.216.34', '10.0.0.5'];
        await expect(assertPublicHost(new URL('https://evil.example.com'), mixed)).rejects.toThrow(/private/);
    });
    it('refuses an unresolvable host', async () => {
        await expect(assertPublicHost(new URL('https://nope.example.com'), async () => { throw new Error('ENOTFOUND'); })).rejects.toThrow(/resolved/);
    });
});

describe('safeFetch', () => {
    it('returns the body of a public page', async () => {
        const fetchImpl: FetchLike = async () => page('<h1>Hi</h1>');
        const result = await safeFetch('https://example.com/', { fetchImpl, resolver: publicResolver });
        expect(result).toMatchObject({ url: 'https://example.com/', status: 200, contentType: 'text/html', body: '<h1>Hi</h1>' });
    });

    it('follows redirects and re-checks every hop', async () => {
        const seen: string[] = [];
        const fetchImpl: FetchLike = async (url) => {
            seen.push(url);
            return url.endsWith('/a') ? redirect('/b') : page('ok', 'text/plain');
        };
        const result = await safeFetch('https://example.com/a', { fetchImpl, resolver: publicResolver });
        expect(seen).toEqual(['https://example.com/a', 'https://example.com/b']);
        expect(result.url).toBe('https://example.com/b');
    });

    it('refuses a redirect to a private address or a bad scheme', async () => {
        await expect(safeFetch('https://example.com/', { fetchImpl: async () => redirect('http://169.254.169.254/latest/meta-data'), resolver: publicResolver })).rejects.toThrow(UnsafeUrlError);
        await expect(safeFetch('https://example.com/', { fetchImpl: async () => redirect('file:///etc/passwd'), resolver: publicResolver })).rejects.toThrow(UnsafeUrlError);
        const hostResolver: Resolver = async (host) => (host === 'internal-app.example.com' ? ['10.0.0.9'] : ['93.184.216.34']);
        await expect(safeFetch('https://example.com/', { fetchImpl: async () => redirect('https://internal-app.example.com/'), resolver: hostResolver })).rejects.toThrow(/private/);
    });

    it('gives up after four redirects', async () => {
        let n = 0;
        const fetchImpl: FetchLike = async () => redirect(`/r${++n}`);
        await expect(safeFetch('https://example.com/', { fetchImpl, resolver: publicResolver })).rejects.toThrow(/Too many redirects/);
        expect(n).toBe(5);
    });

    it('refuses other content types and error statuses', async () => {
        await expect(safeFetch('https://example.com/x', { fetchImpl: async () => page('{}', 'application/json'), resolver: publicResolver })).rejects.toThrow(/content type/);
        await expect(safeFetch('https://example.com/x', { fetchImpl: async () => page('no', 'text/html', 404), resolver: publicResolver })).rejects.toThrow(/404/);
    });

    it('allows extra content types when asked (sitemaps)', async () => {
        const result = await safeFetch('https://example.com/sitemap.xml', { fetchImpl: async () => page('<urlset/>', 'application/xml'), resolver: publicResolver, accept: ['application/xml'] });
        expect(result.body).toBe('<urlset/>');
    });

    it('enforces the size cap', async () => {
        await expect(safeFetch('https://example.com/', { fetchImpl: async () => page('x'.repeat(5000)), resolver: publicResolver, maxBytes: 1000 })).rejects.toThrow(/larger/);
    });

    it('never calls fetch for a blocked host', async () => {
        let called = false;
        const fetchImpl: FetchLike = async () => {
            called = true;
            return page('x');
        };
        await expect(safeFetch('http://10.0.0.1/', { fetchImpl, resolver: publicResolver })).rejects.toThrow(UnsafeUrlError);
        expect(called).toBe(false);
    });
});
