/**
 * Governance console, pure local logic: policy source parsing/validation, line diff, role matrix, PII/secret scan,
 * residency draft and dependency checklist. Nothing here talks to the API; the components feed it what the existing
 * contracts expose, so every rule can be unit tested without a browser.
 */

// ---------------------------------------------------------------------------
// Policy documents
// ---------------------------------------------------------------------------

/** Versioned policy-as-code documents live in DocumentsService under this kind/scope. */
export const POLICY_KIND = 'policy';
export const POLICY_SCOPE = 'global';

export type PolicyFormat = 'json' | 'yaml';
export type PolicyObject = Record<string, unknown>;

export interface PolicyParseResult {
    format: PolicyFormat;
    value: PolicyObject | null;
    errors: string[];
}

export interface PolicyValidation {
    errors: string[];
    warnings: string[];
}

export interface PolicyCheck extends PolicyValidation {
    format: PolicyFormat;
    value: PolicyObject | null;
}

/** Extract the editable source from an existing document; older documents may only hold structured data. */
export function policySourceFrom(document: { data: Record<string, unknown> }): string {
    const source = document.data.source;
    return typeof source === 'string' ? source : JSON.stringify(document.data, null, 2);
}

/** The payload DocumentsService stores for a policy version. */
export function policyData(source: string): Record<string, unknown> {
    return { source };
}

class PolicySyntaxError extends Error {
    constructor(readonly line: number, message: string) {
        super(message);
        this.name = 'PolicySyntaxError';
    }
}

const AGENT_ROLES = ['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator'] as const;
const POLICY_ACTIONS = [
    'job.create',
    'job.cancel',
    'job.retry',
    'repo.read',
    'repo.write',
    'tool.invoke',
    'mcp.use',
    'settings.write',
    'policy.write',
    'access.approve',
] as const;
const TOP_LEVEL_KEYS = new Set(['version', 'name', 'description', 'rules']);
const RULE_KEYS = new Set(['id', 'description', 'effect', 'actions', 'roles', 'subjects', 'resources']);
const RULE_ID = /^[a-z][a-z0-9_-]{1,63}$/;
const ACTION_ID = /^[a-z][a-z0-9_.-]*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Remove a `#` comment, leaving `#` inside quotes alone. */
function stripYamlComment(line: string): string {
    let quote: '"' | "'" | null = null;
    for (let index = 0; index < line.length; index += 1) {
        const character = line[index]!;
        if (quote) {
            if (character === quote && line[index - 1] !== '\\') quote = null;
            continue;
        }
        if (character === '"' || character === "'") {
            quote = character;
            continue;
        }
        if (character === '#') return line.slice(0, index);
    }
    return line;
}

function unquote(value: string): string {
    const text = value.trim();
    if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
        try {
            return JSON.parse(text) as string;
        } catch {
            return text.slice(1, -1);
        }
    }
    if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'");
    return text;
}

/** Split `key: rest` at the first colon that is outside quotes and followed by a space or the end. */
function splitKey(text: string): { key: string; rest: string } | null {
    let quote: '"' | "'" | null = null;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index]!;
        if (quote) {
            if (character === quote && text[index - 1] !== '\\') quote = null;
            continue;
        }
        if (character === '"' || character === "'") {
            quote = character;
            continue;
        }
        if (character === ':') {
            const after = text.slice(index + 1);
            if (after === '' || after.startsWith(' ')) return { key: text.slice(0, index).trim(), rest: after.trim() };
        }
    }
    return null;
}

/** Split a comma-separated inline list, ignoring commas inside quotes or nested brackets. */
function splitInline(text: string): string[] {
    const pieces: string[] = [];
    let quote: '"' | "'" | null = null;
    let depth = 0;
    let start = 0;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index]!;
        if (quote) {
            if (character === quote && text[index - 1] !== '\\') quote = null;
            continue;
        }
        if (character === '"' || character === "'") quote = character;
        else if (character === '[' || character === '{') depth += 1;
        else if (character === ']' || character === '}') depth -= 1;
        else if (character === ',' && depth === 0) {
            pieces.push(text.slice(start, index).trim());
            start = index + 1;
        }
    }
    pieces.push(text.slice(start).trim());
    return pieces.filter((piece) => piece.length > 0);
}

function parseScalar(raw: string, line: number): unknown {
    const text = raw.trim();
    if (text === '') return null;
    if (text.startsWith('"')) {
        if (!text.endsWith('"') || text.length === 1) throw new PolicySyntaxError(line, 'Unterminated double-quoted string');
        try {
            return JSON.parse(text) as string;
        } catch {
            throw new PolicySyntaxError(line, `Invalid double-quoted string: ${text}`);
        }
    }
    if (text.startsWith("'")) {
        if (!text.endsWith("'") || text.length === 1) throw new PolicySyntaxError(line, 'Unterminated single-quoted string');
        return text.slice(1, -1).replace(/''/g, "'");
    }
    if (text.startsWith('[')) {
        if (!text.endsWith(']')) throw new PolicySyntaxError(line, 'Inline list is missing its closing "]"');
        return splitInline(text.slice(1, -1)).map((piece) => parseScalar(piece, line));
    }
    if (text.startsWith('{')) {
        try {
            const value = JSON.parse(text) as unknown;
            if (!isPlainObject(value)) throw new Error('not an object');
            return value;
        } catch {
            throw new PolicySyntaxError(line, 'Inline objects must use JSON syntax (quote the keys)');
        }
    }
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (text === 'null' || text === '~') return null;
    if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
    if (/^[|>&*]/.test(text)) throw new PolicySyntaxError(line, 'Block scalars, anchors and aliases are not supported; use plain values');
    return text;
}

/** A small, indentation-based YAML subset: mappings, lists, scalars, inline lists and quoted strings. */
function parseYaml(text: string): PolicyObject {
    interface YamlLine {
        line: number;
        indent: number;
        text: string;
    }
    const lines: YamlLine[] = [];
    text.split(/\r?\n/).forEach((raw, index) => {
        const withoutComment = stripYamlComment(raw);
        if (!withoutComment.trim() || /^\s*(---|\.\.\.)\s*$/.test(withoutComment)) return;
        const indent = /^ */.exec(withoutComment)?.[0].length ?? 0;
        if (withoutComment[indent] === '\t') throw new PolicySyntaxError(index + 1, 'Use spaces for indentation, not tabs');
        lines.push({ line: index + 1, indent, text: withoutComment.slice(indent).trimEnd() });
    });
    if (!lines.length) throw new PolicySyntaxError(1, 'The document is empty');

    let at = 0;
    const peek = () => lines[at];
    const advance = () => lines[at++];

    function parseBlock(indent: number): unknown {
        const first = peek();
        if (!first) return null;
        return first.text === '-' || first.text.startsWith('- ') ? parseSequence(indent) : parseMapping(indent);
    }

    function parseMapping(indent: number): PolicyObject {
        const result: PolicyObject = {};
        while (at < lines.length) {
            const line = peek()!;
            if (line.indent < indent) break;
            if (line.indent > indent) throw new PolicySyntaxError(line.line, 'Unexpected indentation');
            if (line.text === '-' || line.text.startsWith('- ')) break;
            const pair = splitKey(line.text);
            if (!pair) throw new PolicySyntaxError(line.line, `Expected "key: value"`);
            advance();
            const key = unquote(pair.key);
            if (key in result) throw new PolicySyntaxError(line.line, `Duplicate key "${key}"`);
            if (pair.rest !== '') {
                result[key] = parseScalar(pair.rest, line.line);
                continue;
            }
            const child = peek();
            result[key] = child && child.indent > indent ? parseBlock(child.indent) : null;
        }
        return result;
    }

    function parseSequence(indent: number): unknown[] {
        const result: unknown[] = [];
        while (at < lines.length) {
            const line = peek()!;
            if (line.indent < indent) break;
            if (line.indent > indent) throw new PolicySyntaxError(line.line, 'Unexpected indentation in a list');
            if (!(line.text === '-' || line.text.startsWith('- '))) break;
            const rest = line.text.slice(1).trim();
            advance();
            if (!rest) {
                const child = peek();
                result.push(child && child.indent > indent ? parseBlock(child.indent) : null);
                continue;
            }
            const pair = splitKey(rest);
            if (!pair) {
                result.push(parseScalar(rest, line.line));
                continue;
            }
            const item: PolicyObject = {};
            const key = unquote(pair.key);
            if (pair.rest !== '') item[key] = parseScalar(pair.rest, line.line);
            else {
                const child = peek();
                item[key] = child && child.indent > indent ? parseBlock(child.indent) : null;
            }
            const child = peek();
            if (child && child.indent > indent) {
                const more = parseMapping(child.indent);
                for (const [nextKey, nextValue] of Object.entries(more)) {
                    if (nextKey in item) throw new PolicySyntaxError(child.line, `Duplicate key "${nextKey}"`);
                    item[nextKey] = nextValue;
                }
            }
            result.push(item);
        }
        return result;
    }

    const value = parseBlock(lines[0]!.indent);
    if (at < lines.length) {
        const line = peek()!;
        throw new PolicySyntaxError(line.line, 'Unexpected indentation');
    }
    if (!isPlainObject(value)) throw new PolicySyntaxError(lines[0]!.line, 'The top level must be a mapping of keys to values');
    return value;
}

/** Parse JSON or the supported YAML subset. Errors carry line numbers when they come from YAML. */
export function parsePolicySource(text: string): PolicyParseResult {
    const trimmed = text.trim();
    if (!trimmed) return { format: 'yaml', value: null, errors: ['The document is empty'] };
    const format: PolicyFormat = trimmed.startsWith('{') || trimmed.startsWith('[') ? 'json' : 'yaml';
    try {
        if (format === 'json') {
            const value = JSON.parse(trimmed) as unknown;
            if (!isPlainObject(value)) return { format, value: null, errors: ['The top level must be a JSON object'] };
            return { format, value, errors: [] };
        }
        return { format, value: parseYaml(text), errors: [] };
    } catch (error) {
        if (error instanceof PolicySyntaxError) return { format, value: null, errors: [`Line ${error.line}: ${error.message}`] };
        return { format, value: null, errors: [error instanceof Error ? error.message : 'Could not parse the document'] };
    }
}

function nonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

/** Strict shape check for the governance policy format. Unknown keys are errors, not silently ignored. */
export function validatePolicy(value: unknown): PolicyValidation {
    const errors: string[] = [];
    const warnings: string[] = [];
    if (!isPlainObject(value)) return { errors: ['The policy must be an object'], warnings };

    for (const key of Object.keys(value)) if (!TOP_LEVEL_KEYS.has(key)) errors.push(`Unknown top-level key "${key}"`);
    if (!Number.isInteger(value.version) || (value.version as number) < 1) errors.push('"version" must be a whole number of at least 1');
    if (value.name !== undefined && !nonEmptyString(value.name)) errors.push('"name" must be a non-empty string');
    if (value.description !== undefined && typeof value.description !== 'string') errors.push('"description" must be a string');

    if (!Array.isArray(value.rules)) {
        errors.push('"rules" must be a list');
        return { errors, warnings };
    }
    if (value.rules.length === 0) errors.push('"rules" must contain at least one rule');
    if (value.rules.length > 500) errors.push('"rules" may contain at most 500 rules');

    const seen = new Set<string>();
    value.rules.forEach((rule, index) => {
        const at = `rules[${index}]`;
        if (!isPlainObject(rule)) {
            errors.push(`${at} must be an object`);
            return;
        }
        for (const key of Object.keys(rule)) if (!RULE_KEYS.has(key)) errors.push(`${at}: unknown key "${key}"`);
        if (!nonEmptyString(rule.id) || !RULE_ID.test(rule.id)) errors.push(`${at}.id must match ${RULE_ID}`);
        else if (seen.has(rule.id)) errors.push(`${at}.id "${rule.id}" is used more than once`);
        else seen.add(rule.id);

        if (rule.description !== undefined && typeof rule.description !== 'string') errors.push(`${at}.description must be a string`);
        if (rule.effect !== 'allow' && rule.effect !== 'deny') errors.push(`${at}.effect must be "allow" or "deny"`);

        if (!Array.isArray(rule.actions) || rule.actions.length === 0) errors.push(`${at}.actions must be a non-empty list`);
        else {
            rule.actions.forEach((action, actionIndex) => {
                if (!nonEmptyString(action) || !ACTION_ID.test(action)) errors.push(`${at}.actions[${actionIndex}] must be a dotted action name`);
                else if (!(POLICY_ACTIONS as readonly string[]).includes(action)) warnings.push(`${at}.actions[${actionIndex}] "${action}" is not a known platform action`);
            });
        }

        if (rule.roles !== undefined) {
            if (!Array.isArray(rule.roles) || rule.roles.length === 0) errors.push(`${at}.roles must be a non-empty list when present`);
            else rule.roles.forEach((role, roleIndex) => {
                if (!nonEmptyString(role)) errors.push(`${at}.roles[${roleIndex}] must be a non-empty string`);
                else if (!(AGENT_ROLES as readonly string[]).includes(role)) errors.push(`${at}.roles[${roleIndex}] "${role}" is not an agent role`);
            });
        }
        for (const key of ['subjects', 'resources'] as const) {
            const list = rule[key];
            if (list === undefined) continue;
            if (!Array.isArray(list) || list.length === 0) errors.push(`${at}.${key} must be a non-empty list when present`);
            else list.forEach((entry, entryIndex) => {
                if (!nonEmptyString(entry)) errors.push(`${at}.${key}[${entryIndex}] must be a non-empty string`);
            });
        }
    });

    return { errors, warnings };
}

/** Parse then validate in one step; this is what the editor runs before saving. */
export function checkPolicySource(text: string): PolicyCheck {
    const parsed = parsePolicySource(text);
    if (parsed.errors.length) return { format: parsed.format, value: parsed.value, errors: parsed.errors, warnings: [] };
    const validation = validatePolicy(parsed.value);
    return { format: parsed.format, value: parsed.value, ...validation };
}

export interface DiffLine {
    kind: 'same' | 'add' | 'remove';
    text: string;
    leftLine: number | null;
    rightLine: number | null;
}

/** Line diff (longest common subsequence). Huge inputs fall back to a coarse prefix/suffix diff to stay bounded. */
export function diffLines(left: string, right: string): DiffLine[] {
    const a = left.split('\n');
    const b = right.split('\n');
    const cells = (a.length + 1) * (b.length + 1);
    if (cells > 4_000_000) return coarseDiff(a, b);

    const table: Uint32Array[] = [];
    for (let index = 0; index <= a.length; index += 1) table.push(new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1) {
        for (let j = b.length - 1; j >= 0; j -= 1) {
            table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
        }
    }

    const lines: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            lines.push({ kind: 'same', text: a[i]!, leftLine: i + 1, rightLine: j + 1 });
            i += 1;
            j += 1;
        } else if (j < b.length && (i >= a.length || table[i]![j + 1]! > table[i + 1]![j]!)) {
            lines.push({ kind: 'add', text: b[j]!, leftLine: null, rightLine: j + 1 });
            j += 1;
        } else {
            lines.push({ kind: 'remove', text: a[i]!, leftLine: i + 1, rightLine: null });
            i += 1;
        }
    }
    return lines;
}

function coarseDiff(a: string[], b: string[]): DiffLine[] {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
    const lines: DiffLine[] = [];
    for (let index = 0; index < prefix; index += 1) lines.push({ kind: 'same', text: a[index]!, leftLine: index + 1, rightLine: index + 1 });
    for (let index = prefix; index < a.length - suffix; index += 1) lines.push({ kind: 'remove', text: a[index]!, leftLine: index + 1, rightLine: null });
    for (let index = prefix; index < b.length - suffix; index += 1) lines.push({ kind: 'add', text: b[index]!, leftLine: null, rightLine: index + 1 });
    for (let index = a.length - suffix; index < a.length; index += 1) {
        lines.push({ kind: 'same', text: a[index]!, leftLine: index + 1, rightLine: b.length - (a.length - index) + 1 });
    }
    return lines;
}

export function diffCounts(lines: DiffLine[]): { added: number; removed: number; same: number } {
    return lines.reduce(
        (counts, line) => {
            counts[line.kind === 'add' ? 'added' : line.kind === 'remove' ? 'removed' : 'same'] += 1;
            return counts;
        },
        { added: 0, removed: 0, same: 0 },
    );
}

// ---------------------------------------------------------------------------
// PII / secret scan (purely local; the server never sees the pasted text)
// ---------------------------------------------------------------------------

export type ScanKind = 'pii' | 'secret';
export type ScanSeverity = 'high' | 'medium' | 'low';

export interface ScanFinding {
    rule: string;
    label: string;
    kind: ScanKind;
    severity: ScanSeverity;
    line: number;
    column: number;
    preview: string;
    length: number;
}

interface ScanRule {
    id: string;
    label: string;
    kind: ScanKind;
    severity: ScanSeverity;
    pattern: RegExp;
    /** When set, the preview is built from this capture group. */
    group?: number;
}

const SCAN_RULES: ScanRule[] = [
    { id: 'private-key', label: 'Private key block', kind: 'secret', severity: 'high', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/ },
    { id: 'aws-access-key', label: 'AWS access key id', kind: 'secret', severity: 'high', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
    { id: 'github-token', label: 'GitHub token', kind: 'secret', severity: 'high', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
    { id: 'slack-token', label: 'Slack token', kind: 'secret', severity: 'high', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    {
        id: 'assigned-secret',
        label: 'Assigned credential',
        kind: 'secret',
        severity: 'medium',
        pattern: /\b(?:api[_-]?key|secret|token|password|passwd|pwd)\b\s*[:=]\s*["']?([A-Za-z0-9_\-./+=]{12,})["']?/i,
        group: 1,
    },
    { id: 'email', label: 'Email address', kind: 'pii', severity: 'medium', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
    { id: 'ssn', label: 'US social security number', kind: 'pii', severity: 'high', pattern: /\b\d{3}-\d{2}-\d{4}\b/ },
    { id: 'phone', label: 'Phone number', kind: 'pii', severity: 'low', pattern: /(?:\+\d{1,3}[\s.-]?)?\(\d{2,4}\)[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/ },
    { id: 'card', label: 'Payment card number', kind: 'pii', severity: 'high', pattern: /\b(?:\d[ -]?){12,18}\d\b/ },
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

function redact(value: string): string {
    if (value.length <= 8) return '•'.repeat(value.length);
    return `${value.slice(0, 4)}${'•'.repeat(Math.min(12, value.length - 8))}${value.slice(-4)}`;
}

/** Scan pasted text locally. Findings carry a redacted preview only; the component never uploads the text. */
export function scanText(text: string): ScanFinding[] {
    const candidates: Array<ScanFinding & { start: number; end: number }> = [];
    text.split(/\r?\n/).forEach((line, lineIndex) => {
        for (const rule of SCAN_RULES) {
            rule.pattern.lastIndex = 0;
            const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
            for (const match of line.matchAll(new RegExp(rule.pattern.source, flags))) {
                const raw = match[rule.group ?? 0] ?? match[0];
                if (rule.id === 'card' && !luhn(raw)) continue;
                const offset = match.index ?? 0;
                const inner = rule.group ? Math.max(0, match[0].indexOf(raw)) : 0;
                candidates.push({
                    rule: rule.id,
                    label: rule.label,
                    kind: rule.kind,
                    severity: rule.severity,
                    line: lineIndex + 1,
                    column: offset + inner + 1,
                    preview: redact(raw),
                    length: raw.length,
                    start: offset + inner,
                    end: offset + inner + raw.length,
                });
            }
        }
    });

    // One secret can trip several rules (a GitHub token is also an assigned credential). Keep the highest-severity
    // finding per overlapping span so the list stays readable.
    const rank: Record<ScanSeverity, number> = { high: 0, medium: 1, low: 2 };
    const kept: Array<ScanFinding & { start: number; end: number }> = [];
    for (const candidate of candidates.sort((left, right) => left.line - right.line || left.start - right.start || rank[left.severity] - rank[right.severity])) {
        const overlaps = kept.some((finding) => finding.line === candidate.line && candidate.start < finding.end && finding.start < candidate.end);
        if (!overlaps) kept.push(candidate);
    }
    return kept.map(({ start: _start, end: _end, ...finding }) => finding);
}

export function scanSummary(findings: ScanFinding[]): { total: number; secrets: number; pii: number; high: number } {
    return {
        total: findings.length,
        secrets: findings.filter((finding) => finding.kind === 'secret').length,
        pii: findings.filter((finding) => finding.kind === 'pii').length,
        high: findings.filter((finding) => finding.severity === 'high').length,
    };
}

// ---------------------------------------------------------------------------
// RBAC / access matrix
// ---------------------------------------------------------------------------

export type RbacAction =
    | 'view'
    | 'managePeople'
    | 'manageSettings'
    | 'managePolicies'
    | 'approveAccess'
    | 'jobs'
    | 'manageMcp'
    | 'useExtensionTools'
    | 'writeRepositories';

export const RBAC_ACTIONS: Array<{ id: RbacAction; label: string }> = [
    { id: 'view', label: 'View dashboard' },
    { id: 'managePeople', label: 'Manage people & tokens' },
    { id: 'manageSettings', label: 'Change settings' },
    { id: 'managePolicies', label: 'Edit policies' },
    { id: 'approveAccess', label: 'Approve access' },
    { id: 'jobs', label: 'Jobs' },
    { id: 'manageMcp', label: 'Manage MCP' },
    { id: 'useExtensionTools', label: 'Extension tools' },
    { id: 'writeRepositories', label: 'Write repositories' },
];

export type RbacCellState = 'allowed' | 'denied' | 'partial' | 'n/a';

export interface RbacCell {
    state: RbacCellState;
    detail: string;
}

export interface RbacRow {
    id: string;
    label: string;
    kind: 'person' | 'token' | 'agent';
    role: string;
    cells: Record<RbacAction, RbacCell>;
}

export interface RbacGap {
    severity: ScanSeverity;
    title: string;
    detail: string;
}

export interface RbacMatrix {
    rows: RbacRow[];
    gaps: RbacGap[];
}

export interface RbacPerson {
    login: string;
    role: 'admin' | 'viewer';
    disabled: boolean;
}

export interface RbacApiToken {
    name: string;
    role: 'admin' | 'viewer';
    revokedAt: string | null;
    expiresAt: string | null;
}

export interface RbacRepoConfig {
    repositoryFullName: string;
    enabled: boolean;
    roles: string[];
    mcpServers: Record<string, { enabled?: boolean }>;
}

export interface RbacProjectRepository {
    repository: string;
    access: 'read' | 'write';
    purpose: string;
    sourceScope: string;
}

export interface RbacPolicyProject {
    title: string;
    policy: { enabled: boolean; overrides: { roles?: string[] } } | null;
}

export interface RbacMcpServer {
    name: string;
    enabled: boolean;
    tokenSet: boolean;
}

export interface RbacExtension {
    name: string;
    enabled: boolean;
    granted: string[];
    requested: string[];
    network: string[];
    tools: Array<{ name: string; readOnly: boolean }>;
    access: { roles: string[]; projects: string[]; allProjects: boolean; disabledTools: string[] };
}

export interface RbacInput {
    users: RbacPerson[];
    tokens: RbacApiToken[];
    repoConfigs: RbacRepoConfig[];
    projectRepositories: RbacProjectRepository[];
    policyProjects: RbacPolicyProject[];
    mcpServers: RbacMcpServer[];
    extensions: RbacExtension[];
}

const AGENT_ROLE_LIST: readonly string[] = AGENT_ROLES;
const ADMIN_ONLY: Array<Exclude<RbacAction, 'view' | 'jobs' | 'useExtensionTools' | 'writeRepositories'>> = [
    'managePeople',
    'manageSettings',
    'managePolicies',
    'approveAccess',
    'manageMcp',
];

function emptyCells(): Record<RbacAction, RbacCell> {
    return Object.fromEntries(RBAC_ACTIONS.map((action) => [action.id, { state: 'n/a', detail: 'Not applicable' }])) as Record<RbacAction, RbacCell>;
}

function humanCells(role: 'admin' | 'viewer', inactiveReason: string | null): Record<RbacAction, RbacCell> {
    const cells = emptyCells();
    if (inactiveReason) {
        for (const action of RBAC_ACTIONS) cells[action.id] = { state: 'denied', detail: inactiveReason };
        return cells;
    }
    cells.view = { state: 'allowed', detail: 'Reads dashboard pages' };
    cells.jobs = role === 'admin'
        ? { state: 'allowed', detail: 'Cancel, retry, pause, steer and replay jobs' }
        : { state: 'denied', detail: 'Viewers are read-only; job controls return 403' };
    for (const action of ADMIN_ONLY) {
        cells[action] = role === 'admin'
            ? { state: 'allowed', detail: 'Administrator' }
            : { state: 'denied', detail: 'Administrator only' };
    }
    cells.useExtensionTools = { state: 'n/a', detail: 'People manage extensions; agent roles use their tools' };
    cells.writeRepositories = { state: 'n/a', detail: 'Agents write repositories through a project policy' };
    return cells;
}

/** Build the access matrix from the existing auth, project, MCP and extension data. */
export function buildRbacMatrix(input: RbacInput, now = Date.now()): RbacMatrix {
    const rows: RbacRow[] = [];
    const gaps: RbacGap[] = [];

    const activeAdminPeople = input.users.filter((user) => !user.disabled && user.role === 'admin');
    const activeAdminTokens = input.tokens.filter((token) => token.role === 'admin' && isTokenActive(token, now));
    const activePeople = input.users.filter((user) => !user.disabled);

    for (const user of input.users) {
        rows.push({
            id: `person:${user.login}`,
            label: user.login,
            kind: 'person',
            role: user.role,
            cells: humanCells(user.role, user.disabled ? 'Account is disabled; it cannot sign in' : null),
        });
    }
    for (const token of input.tokens) {
        const inactive = !isTokenActive(token, now);
        const reason = token.revokedAt ? 'Token is revoked' : inactive ? 'Token has expired' : null;
        rows.push({
            id: `token:${token.name}`,
            label: token.name,
            kind: 'token',
            role: token.role,
            cells: humanCells(token.role, reason),
        });
    }

    const configuredRoles = new Set<string>();
    for (const config of input.repoConfigs) if (config.enabled) for (const role of config.roles) configuredRoles.add(role);
    for (const project of input.policyProjects) {
        if (!project.policy?.enabled) continue;
        for (const role of project.policy.overrides.roles ?? []) configuredRoles.add(role);
    }

    const writableRepositories = input.projectRepositories.filter((repository) => repository.access === 'write');
    const usableExtensions = input.extensions.filter((extension) => extension.enabled && extension.granted.includes('tools') && extension.tools.length > 0);

    for (const role of AGENT_ROLE_LIST) {
        if (!configuredRoles.has(role)) {
            rows.push({
                id: `agent:${role}`,
                label: role,
                kind: 'agent',
                role,
                cells: { ...emptyCells(), jobs: { state: 'denied', detail: 'No enabled project policy includes this role' } },
            });
            continue;
        }
        const configs = input.repoConfigs.filter((config) => config.enabled && config.roles.includes(role));
        const cells = emptyCells();
        cells.view = { state: 'n/a', detail: 'Agents do not sign in to the dashboard' };
        cells.managePeople = { state: 'n/a', detail: 'People only' };
        cells.manageSettings = { state: 'n/a', detail: 'People only' };
        cells.managePolicies = { state: 'n/a', detail: 'People only' };
        cells.manageMcp = { state: 'n/a', detail: 'People only' };
        cells.approveAccess = { state: 'denied', detail: 'Agents may request access; only people approve it' };
        cells.jobs = {
            state: 'allowed',
            detail: configs.length
                ? `Triggered in ${configs.map((config) => config.repositoryFullName).join(', ')}`
                : 'Enabled by a project policy overlay',
        };

        const usable = usableExtensions.filter((extension) => {
            const roleAllowed = !extension.access.roles.length || extension.access.roles.includes(role);
            const projectAllowed = extension.access.allProjects || extension.access.projects.length > 0;
            return roleAllowed && projectAllowed && extension.tools.some((tool) => !extension.access.disabledTools.includes(tool.name));
        });
        cells.useExtensionTools = usable.length
            ? { state: 'allowed', detail: `Can use ${usable.map((extension) => extension.name).join(', ')}` }
            : { state: usableExtensions.length ? 'denied' : 'n/a', detail: usableExtensions.length ? 'No enabled extension grants tools to this role and project set' : 'No extension grants agent tools' };

        const writeCount = writableRepositories.length;
        cells.writeRepositories = writeCount
            ? { state: 'partial', detail: `${writeCount} repositor${writeCount === 1 ? 'y has' : 'ies have'} write access; the check is project-wide, not narrowed to this role` }
            : { state: 'denied', detail: 'No project repository has write access' };
        rows.push({ id: `agent:${role}`, label: role, kind: 'agent', role, cells });
    }

    if (!activeAdminPeople.length && !activeAdminTokens.length) {
        gaps.push({
            severity: 'high',
            title: 'No active administrator',
            detail: input.users.length || input.tokens.length
                ? 'Every administrator account or token is disabled, revoked or expired.'
                : 'Nobody can sign in yet, so user, token and policy management is unreachable.',
        });
    }
    if (!activePeople.length) gaps.push({ severity: 'high', title: 'No active dashboard user', detail: 'Only API tokens can call the API; nobody can sign in to the dashboard.' });

    for (const server of input.mcpServers) {
        if (server.enabled && !server.tokenSet) {
            gaps.push({ severity: 'medium', title: `MCP server “${server.name}” has no token`, detail: 'It is enabled for jobs but stores no credential; servers that require auth will fail at call time.' });
        }
    }
    for (const extension of input.extensions) {
        if (!extension.enabled) continue;
        if (extension.requested.includes('tools') && !extension.granted.includes('tools')) {
            gaps.push({ severity: 'medium', title: `Extension “${extension.name}” cannot use its tools`, detail: 'It requests the tools permission but it was not granted, so its tools never reach agents.' });
        }
        if (extension.granted.includes('tools') && extension.tools.length && !extension.access.roles.length && !extension.access.allProjects) {
            gaps.push({ severity: 'medium', title: `Extension “${extension.name}” tools reach nobody`, detail: 'The tools permission is granted, but no role and no project can use them.' });
        }
        if (extension.granted.includes('tools') && extension.tools.length && extension.access.disabledTools.length === extension.tools.length) {
            gaps.push({ severity: 'medium', title: `Extension “${extension.name}” has every tool disabled`, detail: 'The permission is granted, but all of its tools are switched off for agents.' });
        }
        if (extension.granted.includes('network') && !extension.network.length) {
            gaps.push({ severity: 'low', title: `Extension “${extension.name}” has network permission but no listed host`, detail: 'The records do not say whether an empty host list means unrestricted or blocked for this extension; confirm the runtime behaviour.' });
        }
    }
    for (const config of input.repoConfigs) {
        if (!config.enabled) continue;
        if (!config.roles.length) gaps.push({ severity: 'medium', title: `Project “${config.repositoryFullName}” enables no agent role`, detail: 'No role can be triggered for this project.' });
    }
    if (!input.repoConfigs.some((config) => config.enabled)) {
        gaps.push({ severity: 'low', title: 'No enabled project policy', detail: 'Agents have no repository to run against until one project is configured.' });
    }
    for (const project of input.policyProjects) {
        if (project.policy?.enabled && !(project.policy.overrides.roles ?? []).length) {
            gaps.push({ severity: 'low', title: `Project “${project.title}” overlay enables no role`, detail: 'The overlay is on but inherits every role from the repository policy.' });
        }
    }
    for (const repository of writableRepositories) {
        if (!repository.purpose.trim()) {
            gaps.push({ severity: 'medium', title: `Write access to “${repository.repository}” has no purpose`, detail: `Granted for ${repository.sourceScope}; there is no recorded reason, so it is hard to review.` });
        }
    }
    for (const token of input.tokens) {
        if (isTokenActive(token, now) && !token.expiresAt) {
            gaps.push({ severity: 'low', title: `API token “${token.name}” never expires`, detail: 'Give routine tokens an expiry date so a leaked one stops working on its own.' });
        }
        if (!isTokenActive(token, now)) {
            gaps.push({ severity: 'low', title: `API token “${token.name}” is inactive`, detail: 'Revoked or expired tokens still appear in the list; remove them to keep the inventory honest.' });
        }
    }

    return { rows, gaps };
}

function isTokenActive(token: RbacApiToken, now: number): boolean {
    if (token.revokedAt) return false;
    if (!token.expiresAt) return true;
    const expiry = new Date(token.expiresAt).getTime();
    return Number.isFinite(expiry) && expiry > now;
}

// ---------------------------------------------------------------------------
// Data residency & retention draft
// ---------------------------------------------------------------------------

export const RESIDENCY_KIND = 'residency';
export const RESIDENCY_SCOPE = 'global';
export const RESIDENCY_KEY = 'draft';

export interface ResidencyDraft {
    primaryRegion: string;
    backupRegion: string;
    dataClasses: string[];
    retentionDays: number;
    deletionSlaDays: number;
    notes: string;
}

export const RESIDENCY_DATA_CLASSES = [
    { id: 'source', label: 'Source code and diffs' },
    { id: 'prompts', label: 'Prompts and model messages' },
    { id: 'logs', label: 'Job logs and events' },
    { id: 'artifacts', label: 'Artifacts and patches' },
    { id: 'audit', label: 'Audit and delivery records' },
];

export const RESIDENCY_REGIONS = [
    { value: '', label: 'Not decided' },
    { value: 'eu', label: 'European Union' },
    { value: 'us', label: 'United States' },
    { value: 'uk', label: 'United Kingdom' },
    { value: 'apac', label: 'Asia-Pacific' },
    { value: 'on-prem', label: 'On-premises / self-hosted region' },
    { value: 'other', label: 'Other (describe in notes)' },
];

export const EMPTY_RESIDENCY: ResidencyDraft = {
    primaryRegion: '',
    backupRegion: '',
    dataClasses: [],
    retentionDays: 0,
    deletionSlaDays: 0,
    notes: '',
};

/** Defensive read of a stored draft; malformed values fall back to the empty draft. */
export function residencyFrom(data: Record<string, unknown> | null | undefined): ResidencyDraft {
    if (!data) return { ...EMPTY_RESIDENCY };
    const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);
    const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback);
    const classes = Array.isArray(data.dataClasses)
        ? data.dataClasses.filter((entry): entry is string => typeof entry === 'string' && RESIDENCY_DATA_CLASSES.some((item) => item.id === entry))
        : [];
    return {
        primaryRegion: text(data.primaryRegion, ''),
        backupRegion: text(data.backupRegion, ''),
        dataClasses: classes,
        retentionDays: number(data.retentionDays, 0),
        deletionSlaDays: number(data.deletionSlaDays, 0),
        notes: text(data.notes, ''),
    };
}

export interface ResidencyProblem {
    field: keyof ResidencyDraft;
    message: string;
}

/** A draft may be incomplete; it may not be internally contradictory. */
export function validateResidency(draft: ResidencyDraft): ResidencyProblem[] {
    const problems: ResidencyProblem[] = [];
    if (!draft.primaryRegion) problems.push({ field: 'primaryRegion', message: 'Choose the primary region, even if it is only planned.' });
    if (draft.backupRegion && draft.backupRegion === draft.primaryRegion) problems.push({ field: 'backupRegion', message: 'A backup region should differ from the primary one.' });
    if (!draft.dataClasses.length) problems.push({ field: 'dataClasses', message: 'Select at least one data class this draft covers.' });
    if (!Number.isInteger(draft.retentionDays) || draft.retentionDays < 0 || draft.retentionDays > 3650) problems.push({ field: 'retentionDays', message: 'Retention must be 0–3650 days (0 = not decided).' });
    if (!Number.isInteger(draft.deletionSlaDays) || draft.deletionSlaDays < 0 || draft.deletionSlaDays > 365) problems.push({ field: 'deletionSlaDays', message: 'Deletion SLA must be 0–365 days (0 = not decided).' });
    return problems;
}

// ---------------------------------------------------------------------------
// License / dependency checklist (local)
// ---------------------------------------------------------------------------

export interface LicenseCheck {
    id: string;
    label: string;
    detail: string;
    category: 'inventory' | 'policy' | 'security' | 'distribution';
}

export const LICENSE_CHECKS: LicenseCheck[] = [
    { id: 'inventory', label: 'Dependency inventory exists', detail: 'A lockfile or SBOM lists every direct and transitive package.', category: 'inventory' },
    { id: 'sbom', label: 'SBOM generated for releases', detail: 'CycloneDX or SPDX output is produced and archived per release.', category: 'inventory' },
    { id: 'allowlist', label: 'Approved licence list written down', detail: 'MIT, Apache-2.0, BSD, ISC (and any others you accept) are explicit.', category: 'policy' },
    { id: 'denylist', label: 'Copyleft licences reviewed', detail: 'AGPL, GPL and LGPL dependencies are either absent or consciously accepted.', category: 'policy' },
    { id: 'transitive', label: 'Transitive licences reviewed', detail: 'Not just the packages you typed yourself.', category: 'policy' },
    { id: 'notices', label: 'Third-party notices published', detail: 'Attribution required by MIT/BSD/Apache ships with the product.', category: 'distribution' },
    { id: 'containers', label: 'Container base images reviewed', detail: 'OS packages and base image licences are accounted for.', category: 'distribution' },
    { id: 'vulnerabilities', label: 'Vulnerabilities triaged', detail: 'No un-reviewed critical advisory in a runtime dependency.', category: 'security' },
    { id: 'pinning', label: 'Versions pinned in the lockfile', detail: 'Builds are reproducible and upgrades are deliberate.', category: 'security' },
];

export function licenceProgress(checked: Record<string, boolean>): { done: number; total: number; ratio: number } {
    const total = LICENSE_CHECKS.length;
    const done = LICENSE_CHECKS.filter((check) => checked[check.id]).length;
    return { done, total, ratio: total ? done / total : 0 };
}

export function activeLicenceGaps(checked: Record<string, boolean>): LicenseCheck[] {
    return LICENSE_CHECKS.filter((check) => !checked[check.id]);
}
