/**
 * Outbound data-loss prevention.
 *
 * Scans tool arguments (the request body a gateway call is about to send) for credential and PII shapes. A finding is
 * either blocked or redacted in place; the scan never stores the matched text, only a masked sample. Pure and
 * deterministic, so it can run before any egress or execution.
 */

export const DLP_ACTIONS = ['block', 'redact'] as const;
export type DlpAction = (typeof DLP_ACTIONS)[number];
export type DlpSeverity = 'high' | 'medium';

export interface DlpPolicy {
    /** What to do when anything is found. */
    action: DlpAction;
    /** Detector ids to run (empty = all). */
    detectors?: readonly string[];
    /** Detector ids to ignore. */
    allow?: readonly string[];
}

export interface DlpFinding {
    detector: string;
    label: string;
    severity: DlpSeverity;
    count: number;
    /** A masked sample; the matched value itself is never returned. */
    sample: string;
}

export interface DlpScan {
    action: 'allow' | DlpAction;
    /** Findings with the sensitive value removed. */
    findings: DlpFinding[];
    /** The scanned value with redactions when the action is `redact`; otherwise the input. */
    value: unknown;
}

interface Detector {
    id: string;
    label: string;
    severity: DlpSeverity;
    pattern: RegExp;
    /** Optional extra check (credit cards use Luhn). */
    confirm?: (match: string) => boolean;
    mask?: (match: string) => string;
}

const MASK = (match: string) => `${match.slice(0, 2)}…${match.slice(-2)}`;
const KEEP_DOMAIN = (match: string) => {
    const at = match.indexOf('@');
    return at > 1 ? `${match[0]}…${match.slice(at)}` : '…';
};

const DETECTORS: readonly Detector[] = [
    { id: 'private-key', label: 'Private key', severity: 'high', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
    { id: 'aws-access-key', label: 'AWS access key', severity: 'high', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
    { id: 'github-token', label: 'GitHub token', severity: 'high', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g },
    { id: 'slack-token', label: 'Slack token', severity: 'high', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
    { id: 'jwt', label: 'JSON web token', severity: 'high', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
    { id: 'bearer-token', label: 'Bearer token', severity: 'high', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g, mask: (match) => `Bearer ${MASK(match.slice(7))}` },
    { id: 'credit-card', label: 'Payment card number', severity: 'high', pattern: /\b(?:\d[ -]?){13,19}\b/g, confirm: luhn, mask: (match) => `•••• ${match.replace(/\D/g, '').slice(-4)}` },
    { id: 'ssn', label: 'US social security number', severity: 'high', pattern: /\b\d{3}-\d{2}-\d{4}\b/g, mask: (match) => `•••-••-${match.slice(-4)}` },
    { id: 'email', label: 'Email address', severity: 'medium', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g, mask: KEEP_DOMAIN },
    { id: 'phone', label: 'Phone number', severity: 'medium', pattern: /\b(?:\+?\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?)?\d{3}[ .-]?\d{3,4}[ .-]?\d{2,4}\b/g, mask: (match) => `••• ${match.replace(/\D/g, '').slice(-2)}` },
];

function luhn(value: string): boolean {
    const digits = value.replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) return false;
    let sum = 0;
    let double = false;
    for (let index = digits.length - 1; index >= 0; index -= 1) {
        let digit = Number(digits[index]);
        if (double) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
        double = !double;
    }
    return sum % 10 === 0;
}

const detectorList = (policy: DlpPolicy): Detector[] => {
    if (!DLP_ACTIONS.includes(policy.action)) throw new TypeError(`unknown DLP action: ${String(policy.action)}`);
    const wanted = new Set(policy.detectors ?? []);
    const ignored = new Set(policy.allow ?? []);
    return DETECTORS.filter((detector) => (!wanted.size || wanted.has(detector.id)) && !ignored.has(detector.id));
};

/** Scan one value. Strings are inspected recursively inside arrays and plain objects. */
export function scanOutbound(value: unknown, policy: DlpPolicy): DlpScan {
    const detectors = detectorList(policy);
    const counts = new Map<string, DlpFinding>();
    const redact = (text: string): string => {
        let output = text;
        for (const detector of detectors) {
            detector.pattern.lastIndex = 0;
            output = output.replace(detector.pattern, (match) => {
                if (detector.confirm && !detector.confirm(match)) return match;
                const existing = counts.get(detector.id);
                counts.set(detector.id, {
                    detector: detector.id,
                    label: detector.label,
                    severity: detector.severity,
                    count: (existing?.count ?? 0) + 1,
                    sample: existing?.sample ?? (detector.mask ?? MASK)(match),
                });
                return `[redacted:${detector.id}]`;
            });
        }
        return output;
    };
    const walk = (current: unknown, depth: number): unknown => {
        if (depth > 16) return '[deep]';
        if (typeof current === 'string') return redact(current);
        if (Array.isArray(current)) return current.map((entry) => walk(entry, depth + 1));
        if (typeof current === 'object' && current !== null) {
            const output: Record<string, unknown> = {};
            for (const [key, entry] of Object.entries(current as Record<string, unknown>)) output[key] = walk(entry, depth + 1);
            return output;
        }
        return current;
    };
    const scanned = walk(value, 0);
    const findings = [...counts.values()].sort((left, right) => (left.severity === right.severity ? right.count - left.count : left.severity === 'high' ? -1 : 1));
    if (!findings.length) return { action: 'allow', findings: [], value };
    // Even a blocked value is returned redacted: a caller that logs the scan result must not leak the match.
    return { action: policy.action, findings, value: scanned };
}
