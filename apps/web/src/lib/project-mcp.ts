/** Header text helpers for the project MCP settings: `Name: value` lines, HTTP-safe names only. */

const HEADER_KEY = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

export function parseHeaderLines(text: string): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
        const at = line.indexOf(':') >= 0 ? line.indexOf(':') : line.indexOf('=');
        if (at <= 0) continue;
        const key = line.slice(0, at).trim();
        const value = line.slice(at + 1).trim();
        if (!HEADER_KEY.test(key) || !value || /[\r\n]/.test(value)) continue;
        headers[key] = value.slice(0, 2000);
    }
    return headers;
}

export function renderHeaderLines(headers: Record<string, string> | undefined): string {
    return Object.entries(headers ?? {}).map(([key, value]) => `${key}: ${value}`).join('\n');
}
