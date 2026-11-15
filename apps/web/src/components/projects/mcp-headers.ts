/** Validation for the project MCP headers textarea: the tab explains what it drops instead of discarding silently. */

const HEADER_KEY = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

export interface HeaderValidation {
    headers: Record<string, string>;
    /** What the editor dropped, in plain words. */
    errors: string[];
}

/** Reads one header per line, accepting `:` or `=`, and explains every line it cannot use. */
export function validateHeaderLines(text: string): HeaderValidation {
    const headers: Record<string, string> = {};
    const errors: string[] = [];
    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const at = trimmed.indexOf(':') >= 0 ? trimmed.indexOf(':') : trimmed.indexOf('=');
        if (at <= 0) {
            errors.push(`“${trimmed}” has no “:”; use Name: value.`);
            continue;
        }
        const key = trimmed.slice(0, at).trim();
        const value = trimmed.slice(at + 1).trim();
        if (!HEADER_KEY.test(key)) {
            errors.push(`“${key}” is not a valid header name.`);
            continue;
        }
        if (!value) {
            errors.push(`“${key}” has no value.`);
            continue;
        }
        if (/[\r\n]/.test(value)) {
            errors.push(`“${key}” spans more than one line.`);
            continue;
        }
        if (Object.hasOwn(headers, key)) errors.push(`“${key}” appears more than once; the last value wins.`);
        headers[key] = value.slice(0, 2000);
    }
    return { headers, errors };
}

export function renderHeaderLines(headers: Record<string, string> | undefined): string {
    return Object.entries(headers ?? {}).map(([key, value]) => `${key}: ${value}`).join('\n');
}

const SECRET_HEADER = /(authorization|token|secret|api[-_]?key|password|passwd|cookie|credential|private[-_]?key)/i;

/** Header names that usually carry a credential: the editor uses this to warn without echoing the value. */
export function secretHeaderNames(headers: Record<string, string> | undefined): string[] {
    return Object.keys(headers ?? {}).filter((key) => SECRET_HEADER.test(key));
}
