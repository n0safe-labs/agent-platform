import { describe, expect, it, vi } from 'vitest';
import { confinedFetch, hostAllowed } from './network';

describe('hostAllowed', () => {
    const allowed = ['example.com', 'api.other.io'];
    it('allows the host and its subdomains', () => {
        expect(hostAllowed('example.com', allowed)).toBe(true);
        expect(hostAllowed('a.b.example.com', allowed)).toBe(true);
        expect(hostAllowed('EXAMPLE.com.', allowed)).toBe(true);
        expect(hostAllowed('api.other.io', allowed)).toBe(true);
    });
    it('refuses look-alikes and parents', () => {
        expect(hostAllowed('badexample.com', allowed)).toBe(false);
        expect(hostAllowed('example.com.evil.net', allowed)).toBe(false);
        expect(hostAllowed('other.io', allowed)).toBe(false);
        expect(hostAllowed('', allowed)).toBe(false);
        expect(hostAllowed('example.com', [])).toBe(false);
    });
});

describe('confinedFetch', () => {
    const ok = () => new Response('ok');
    it('refuses everything without the network permission', async () => {
        const base = vi.fn(async () => ok());
        const f = confinedFetch({ pluginId: 'p', allowedHosts: ['example.com'], networkGranted: false, base: base as unknown as typeof fetch });
        await expect(f('https://example.com/')).rejects.toThrow(/no network permission/);
        expect(base).not.toHaveBeenCalled();
    });
    it('refuses hosts the manifest does not list', async () => {
        const base = vi.fn(async () => ok());
        const f = confinedFetch({ pluginId: 'p', allowedHosts: ['example.com'], networkGranted: true, base: base as unknown as typeof fetch });
        await expect(f('https://badexample.com/')).rejects.toThrow(/may not reach/);
        await expect(f('file:///etc/passwd')).rejects.toThrow(/http/);
        await expect(f('https://api.example.com/x')).resolves.toBeInstanceOf(Response);
    });
    it('does not follow a redirect off the allowed hosts', async () => {
        const base = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.net/' } }));
        const f = confinedFetch({ pluginId: 'p', allowedHosts: ['example.com'], networkGranted: true, base: base as unknown as typeof fetch });
        await expect(f('https://example.com/')).rejects.toThrow(/may not reach/);
        expect(base).toHaveBeenCalledTimes(1);
    });
});
