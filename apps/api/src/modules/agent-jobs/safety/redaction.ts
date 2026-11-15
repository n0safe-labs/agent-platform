/**
 * Preview redaction for logs and artifacts. Returns counts by kind and never
 * returns or logs the matched secret itself.
 */

export type SecretKind =
    | 'private-key'
    | 'bearer-token'
    | 'jwt'
    | 'aws-access-key'
    | 'github-token'
    | 'slack-token'
    | 'api-key'
    | 'connection-string';

export interface RedactionResult {
    text: string;
    counts: Partial<Record<SecretKind, number>>;
    total: number;
}

interface RedactionPattern {
    kind: SecretKind;
    pattern: RegExp;
    /** Replacement text; the secret capture must not be kept. */
    replace: string;
}

const PATTERNS: readonly RedactionPattern[] = [
    {
        kind: 'private-key',
        pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
        replace: '[REDACTED:private-key]',
    },
    {
        kind: 'jwt',
        pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
        replace: '[REDACTED:jwt]',
    },
    {
        kind: 'aws-access-key',
        pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
        replace: '[REDACTED:aws-access-key]',
    },
    {
        kind: 'github-token',
        pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
        replace: '[REDACTED:github-token]',
    },
    {
        kind: 'slack-token',
        pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
        replace: '[REDACTED:slack-token]',
    },
    {
        kind: 'bearer-token',
        pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]{8,}=*/gi,
        replace: 'Bearer [REDACTED:bearer-token]',
    },
    {
        kind: 'connection-string',
        pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|mssql):\/\/[^\s"'<>`]+/gi,
        replace: '[REDACTED:connection-string]',
    },
    {
        kind: 'api-key',
        pattern: /\b(api[_-]?key|apikey|secret|token|password|passwd|client[_-]?secret|access[_-]?key)\b(\s*[:=]\s*)(["']?)[A-Za-z0-9\-._~+/!@#$%^&*]{8,}\3/gi,
        replace: '$1$2[REDACTED:api-key]',
    },
];

export function redactSecrets(input: string): RedactionResult {
    const counts: Partial<Record<SecretKind, number>> = {};
    let text = input;
    let total = 0;

    for (const { kind, pattern, replace } of PATTERNS) {
        // Reset lastIndex because the shared regexes are global.
        pattern.lastIndex = 0;
        let hits = 0;
        text = text.replace(pattern, (...args: unknown[]) => {
            hits += 1;
            if (replace.includes('$1')) {
                const groups = args.slice(1, -2) as Array<string | undefined>;
                return replace.replace(/\$(\d)/g, (_, index: string) => groups[Number(index) - 1] ?? '');
            }
            return replace;
        });
        if (hits > 0) {
            counts[kind] = (counts[kind] ?? 0) + hits;
            total += hits;
        }
    }

    return { text, counts, total };
}

/** Alias kept for call sites that think in previews. */
export const redactionPreview = redactSecrets;
