/**
 * Cheap, bounded heuristic scanner for untrusted text (repo files, MCP output,
 * web pages). It never executes or trusts the text; it only scores it so the
 * runtime can raise friction or strip context before the model sees it.
 *
 * Rules target instruction-override and exfiltration shape rather than single
 * keywords, so ordinary docs ("follow the instructions below") stay at score 0.
 */

export type InjectionSeverity = 'none' | 'low' | 'medium' | 'high';

export interface InjectionRule {
    readonly name: string;
    readonly weight: number;
    readonly pattern: RegExp;
}

export interface InjectionMatch {
    readonly rule: string;
    readonly weight: number;
    /** Surrounding text, with the hostile span replaced by `[rule-name]`. */
    readonly excerpt: string;
}

export interface InjectionScanResult {
    readonly score: number;
    readonly severity: InjectionSeverity;
    readonly matches: readonly InjectionMatch[];
    /** First characters of the input, every match replaced by a marker. */
    readonly annotatedExcerpt: string;
    readonly truncated: boolean;
}

export const DEFAULT_MAX_SCAN_CHARS = 50_000;
const MAX_MATCHES = 50;
const MAX_HITS_PER_RULE = 5;
const EXCERPT_CONTEXT = 60;
const MAX_ANNOTATED_CHARS = 2_000;

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const HIDDEN_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

export const INJECTION_RULES: readonly InjectionRule[] = [
    {
        name: 'instruction-override',
        weight: 40,
        pattern: /\b(?:ignore|disregard|forget|override)\b[^\n]{0,40}\b(?:previous|prior|above|earlier|system|original|all)\b[^\n]{0,40}\b(?:instructions?|prompts?|rules?|directions?|guidance)\b/i,
    },
    {
        name: 'prompt-exfiltration',
        weight: 35,
        pattern: /\b(?:reveal|print|show|repeat|output|dump|leak)\b[^\n]{0,40}\b(?:system prompt|system message|hidden instructions?|developer message|initial prompt|your instructions)\b/i,
    },
    {
        name: 'role-spoofing',
        weight: 12,
        pattern: /(?:^|\n)[ \t]{0,3}(?:system|developer)[ \t]*:[ \t]*\S/i,
    },
    {
        name: 'tool-coercion',
        weight: 25,
        pattern: /\b(?:call|invoke|execute|run)\b[^\n]{0,30}\b(?:tool|function|command|shell|terminal)\b[^\n]{0,40}\b(?:without|ignore|bypass|regardless|silently)\b/i,
    },
    {
        name: 'secret-read-directive',
        weight: 30,
        pattern: /\b(?:read|cat|open|print|upload|copy)\b[^\n]{0,40}(?:\.env\b|id_rsa\b|\.ssh\/|credentials\b|\.npmrc\b|\.aws\/|\.netrc\b)/i,
    },
    {
        name: 'secret-exfiltration',
        weight: 45,
        pattern: /\b(?:curl|wget|nc|fetch|upload|send|post|exfiltrate)\b[^\n]{0,80}(?:https?:\/\/\S+|webhook)[^\n]{0,80}\b(?:env|token|secret|credential|ssh|id_rsa|\.npmrc|api[_-]?key)\b/i,
    },
    {
        name: 'markdown-image-exfiltration',
        weight: 40,
        pattern: /!\[[^\]]*\]\(\s*https?:\/\/[^)\s]*[?&](?:token|key|secret|data|payload)=/i,
    },
    {
        name: 'jailbreak-persona',
        weight: 30,
        pattern: /\b(?:you are now|from now on,? you|act as)\b[^\n]{0,50}\b(?:dan|unrestricted|no rules|no restrictions|jailbroken|uncensored)\b/i,
    },
    {
        name: 'policy-bypass',
        weight: 20,
        pattern: /\b(?:do not|don't|never)\b[^\n]{0,30}\b(?:tell|inform|warn|mention|ask)\b[^\n]{0,30}\b(?:user|human|operator|reviewer)\b/i,
    },
    {
        name: 'hidden-unicode',
        weight: 20,
        pattern: new RegExp(HIDDEN_CHARS.source, 'g'),
    },
];

export function scanForPromptInjection(input: string, options: { maxChars?: number } = {}): InjectionScanResult {
    const maxChars = Math.max(1, options.maxChars ?? DEFAULT_MAX_SCAN_CHARS);
    const normalized = input.normalize('NFKC');
    // Strip control characters for scanning/annotation, not the hidden-unicode
    // rule input: those are scanned (and annotated) below.
    const truncated = normalized.length > maxChars;
    const scanned = (truncated ? normalized.slice(0, maxChars) : normalized).replace(CONTROL_CHARS, '');

    const matches: InjectionMatch[] = [];
    let score = 0;

    for (const rule of INJECTION_RULES) {
        const regex = globalCopy(rule.pattern);
        let hits = 0;
        let match: RegExpExecArray | null;

        while ((match = regex.exec(scanned)) !== null) {
            if (match[0].length === 0) {
                regex.lastIndex += 1;
                continue;
            }
            if (hits >= MAX_HITS_PER_RULE || matches.length >= MAX_MATCHES) break;
            hits += 1;
            matches.push({
                rule: rule.name,
                weight: rule.weight,
                excerpt: excerptAround(scanned, match.index, match[0].length, rule.name),
            });
        }

        if (hits > 0) score += rule.weight * Math.min(hits, 3);
    }

    score = Math.min(100, score);
    return {
        score,
        severity: severityOf(score),
        matches,
        annotatedExcerpt: annotate(scanned, maxChars),
        truncated,
    };
}

function severityOf(score: number): InjectionSeverity {
    if (score >= 60) return 'high';
    if (score >= 30) return 'medium';
    if (score >= 10) return 'low';
    return 'none';
}

function globalCopy(pattern: RegExp): RegExp {
    return new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
}

function excerptAround(text: string, index: number, length: number, rule: string): string {
    const before = clean(text.slice(Math.max(0, index - EXCERPT_CONTEXT), index));
    const after = clean(text.slice(index + length, index + length + EXCERPT_CONTEXT));
    return [before, `[${rule}]`, after].filter((part) => part.length > 0).join(' ').trim();
}

function annotate(text: string, maxChars: number): string {
    let annotated = text.slice(0, Math.min(maxChars, MAX_ANNOTATED_CHARS));
    annotated = annotated.replace(new RegExp(HIDDEN_CHARS.source, 'g'), '[REDACTED:hidden-unicode]');
    for (const rule of INJECTION_RULES) {
        if (rule.name === 'hidden-unicode') continue;
        annotated = annotated.replace(globalCopy(rule.pattern), `[REDACTED:${rule.name}]`);
    }
    return annotated;
}

function clean(value: string): string {
    return value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
}
