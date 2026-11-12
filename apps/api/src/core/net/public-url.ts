/**
 * Whether an external service (GitHub, Jira...) could reach this URL: http(s) to a host that is not localhost, a loopback/private/link-local
 * address or a single-label/internal name. Conservative: when in doubt it says no, which only costs a warning.
 */
export function isPublicUrl(value: string): boolean {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return false;
    if (host.includes(':')) return !(host === '::1' || host === '::' || /^f[cd]/.test(host) || host.startsWith('fe80')); // IPv6 loopback / unique-local / link-local
    const octets = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (octets) {
        const [a, b] = [Number(octets[1]), Number(octets[2])];
        return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224);
    }
    return host.includes('.'); // a name without a dot (e.g. a docker service name) is not on the public internet
}

