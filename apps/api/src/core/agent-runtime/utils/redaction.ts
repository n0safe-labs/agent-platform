/**
 * Redaction of secrets before anything is persisted, streamed or logged.
 *
 * Worker tokens, GitHub tokens and provider credentials must never reach job
 * events, result artifacts, dashboard responses or telemetry.
 */

const PATTERNS: RegExp[] = [
    /ghp_[A-Za-z0-9]{20,}/g,
    /github_pat_[A-Za-z0-9_]{20,}/g,
    /ghs_[A-Za-z0-9]{20,}/g,
    /gl(?:pat|dt|ptt|oas|cbt|rt|ft|soat)-[A-Za-z0-9_-]{20,}/g,
    /Bearer\s+[A-Za-z0-9._~+/-]{10,}=*/gi,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    /sk-[A-Za-z0-9_-]{16,}/g,
    /([?&]tkn=)[^\s&"'\x1b]+/g,
    /(connection-token(?:=|\s+))[^\s"'\x1b]+/g,
];

const SENSITIVE_KEY = /(token|secret|password|passwd|api[_-]?key|private[_-]?key|authorization)/i;

/**
 * Replace known secret values and secret-shaped substrings with a placeholder.
 * `extra` should contain live secret values (never logged themselves).
 */
export function redactSecrets(text: string, extra: readonly string[] = []): string {
    let output = text;
    for (const secret of extra) {
        if (secret && secret.length >= 6) {
            output = output.split(secret).join('[redacted]');
        }
    }
    for (const pattern of PATTERNS) {
        output = output.replace(pattern, (_match, prefix?: string) =>
            typeof prefix === 'string' ? `${prefix}[redacted]` : '[redacted]',
        );
    }
    return output;
}

/** Deep-redact an object: secret-shaped keys are dropped, strings are scrubbed. */
export function redactObject(value: unknown, extra: readonly string[] = [], depth = 0): unknown {
    if (value == null || depth > 8) return value;
    if (typeof value === 'string') return redactSecrets(value, extra);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map((entry) => redactObject(entry, extra, depth + 1));
    if (typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
            if (SENSITIVE_KEY.test(key)) {
                out[key] = '[redacted]';
                continue;
            }
            out[key] = redactObject(entry, extra, depth + 1);
        }
        return out;
    }
    return value;
}

/** Turn any thrown value into a bounded, sanitized diagnostic string. */
export function sanitizeError(error: unknown, extra: readonly string[] = []): string {
    const message = error instanceof Error ? error.message : String(error);
    return redactSecrets(message, extra).slice(0, 2000);
}
