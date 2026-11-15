/**
 * Platform Studio helpers: document addresses, JSON documents, version diffs, generated skill files and the
 * deterministic pieces of the harness/workflow previews. Pure, so every rule here can be tested without a browser.
 */
import type { DocumentView } from '@agent-platform/api-contracts';

export const GLOBAL_SCOPE = 'global';

export const STUDIO_KINDS = ['harness', 'workflow', 'skill', 'prompt', 'template', 'experiment'] as const;
export type StudioKind = (typeof STUDIO_KINDS)[number];

export const KIND_LABEL: Record<StudioKind, string> = {
    harness: 'Harness',
    workflow: 'Workflow',
    skill: 'Skill',
    prompt: 'Prompt',
    template: 'Template',
    experiment: 'Experiment',
};

export interface ScopePlace {
    platform: string;
    platformName: string;
    id: string;
    label: string;
    kind: 'repository' | 'project';
}

export interface ScopeChoice {
    value: string;
    label: string;
    group: string;
}

/** A document scope is `global` or `<platform>:<project>`; this is the same address playbooks and schedules use. */
export function scopeOfPlace(place: Pick<ScopePlace, 'platform' | 'id'>): string {
    return `${place.platform}:${place.id}`;
}

export function scopeChoices(places: readonly ScopePlace[]): ScopeChoice[] {
    return places.map((place) => ({
        value: scopeOfPlace(place),
        label: `${place.platformName} · ${place.label}`,
        group: place.kind === 'repository' ? 'Repositories' : 'Projects',
    }));
}

export function scopeLabel(scope: string, choices: readonly Pick<ScopeChoice, 'value' | 'label'>[]): string {
    if (!scope || scope === GLOBAL_SCOPE) return 'Organisation';
    return choices.find((choice) => choice.value === scope)?.label ?? scope;
}

// ------------------------------------------------------------------ documents as JSON
export const DOCUMENT_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function isDocumentKey(value: string): boolean {
    return DOCUMENT_KEY_PATTERN.test(value.trim());
}

/** "Security review v2" becomes `security-review-v2`; never collides with a key already in use. */
export function keyFromName(name: string, taken: readonly string[] = []): string {
    const base = name
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
        .slice(0, 60);
    const safe = base && /^[a-zA-Z0-9]/.test(base) ? base : `document${base ? `-${base}` : ''}`;
    let key = safe;
    for (let n = 2; taken.includes(key); n++) key = `${safe}-${n}`;
    return key;
}

export type ParsedJson = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

/** A document is always a JSON object at the top level; the editor says why when it is not. */
export function parseJsonObject(text: string): ParsedJson {
    if (!text.trim()) return { ok: false, error: 'The document is empty.' };
    try {
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'The document must be a JSON object.' };
        return { ok: true, value: value as Record<string, unknown> };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Not valid JSON.' };
    }
}

export function prettyJson(value: unknown): string {
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return String(value);
    }
}

/** Read a field without trusting its shape: documents are free-form and may come from an older version. */
export function str(value: unknown, fallback = ''): string {
    return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback;
}

export function num(value: unknown, fallback = 0): number {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : fallback;
}

export function truthy(value: unknown, fallback = false): boolean {
    return typeof value === 'boolean' ? value : fallback;
}

/** Names from a list that may hold strings or objects (`{name}`, `{id}`, `{key}`). */
export function names(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
        if (typeof entry === 'string') return [entry];
        if (entry && typeof entry === 'object') {
            const record = entry as Record<string, unknown>;
            const name = record.name ?? record.id ?? record.key;
            if (typeof name === 'string') return [name];
        }
        return [];
    });
}

export function linesOf(text: string): string[] {
    return text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
}

/** `name = value` (or `name: value`) per line. */
export function pairsOf(text: string): Array<{ name: string; value: string }> {
    return linesOf(text).flatMap((line) => {
        const index = line.search(/[=:]/);
        if (index < 1) return [];
        const name = line.slice(0, index).trim();
        return name ? [{ name, value: line.slice(index + 1).trim() }] : [];
    });
}

// ------------------------------------------------------------------------- version diff
export type JsonChangeKind = 'added' | 'removed' | 'changed';
export interface JsonChange {
    path: string;
    before: unknown;
    after: unknown;
    kind: JsonChangeKind;
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** A structural diff of two document versions, key by key. The first `limit` changes are enough for a review. */
export function diffJson(before: unknown, after: unknown, limit = 200): JsonChange[] {
    const changes: JsonChange[] = [];
    const push = (path: string, kind: JsonChangeKind, from: unknown, to: unknown) => {
        if (changes.length < limit) changes.push({ path, before: from, after: to, kind });
    };
    const walk = (from: unknown, to: unknown, path: string, fromHas: boolean, toHas: boolean) => {
        if (changes.length >= limit) return;
        if (!fromHas && !toHas) return;
        if (!fromHas) return push(path, 'added', undefined, to);
        if (!toHas) return push(path, 'removed', from, undefined);
        if (from === to) return;
        if (Array.isArray(from) && Array.isArray(to)) {
            const length = Math.max(from.length, to.length);
            for (let index = 0; index < length; index++) {
                walk(from[index], to[index], `${path}[${index}]`, index < from.length, index < to.length);
            }
            return;
        }
        if (isObject(from) && isObject(to)) {
            for (const key of [...new Set([...Object.keys(from), ...Object.keys(to)])].sort()) {
                walk(from[key], to[key], path ? `${path}.${key}` : key, key in from, key in to);
            }
            return;
        }
        push(path, 'changed', from, to);
    };
    walk(before, after, '', true, true);
    return changes;
}

export function summarizeDiff(changes: readonly JsonChange[]): { added: number; removed: number; changed: number } {
    const summary = { added: 0, removed: 0, changed: 0 };
    for (const change of changes) summary[change.kind] += 1;
    return summary;
}

export function versionsNewestFirst<T extends { version: number }>(versions: readonly T[]): T[] {
    return [...versions].sort((a, b) => b.version - a.version);
}

export function nextVersion(versions: readonly { version: number }[]): number {
    return versions.reduce((highest, entry) => Math.max(highest, entry.version), 0) + 1;
}

export function documentAddress(document: Pick<DocumentView, 'kind' | 'scope' | 'key'>): string {
    return `${document.kind} · ${document.scope} · ${document.key}`;
}

// ----------------------------------------------------------------------- lint feedback
export type IssueLevel = 'error' | 'warning' | 'info';
export interface StudioIssue {
    level: IssueLevel;
    message: string;
    path?: string;
}

function issueFrom(value: unknown, fallback: IssueLevel = 'error'): StudioIssue | null {
    if (typeof value === 'string') return value.trim() ? { level: fallback, message: value } : null;
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const message = record.message ?? record.msg ?? record.issue ?? record.reason ?? record.description;
    if (typeof message !== 'string' || !message.trim()) return null;
    const raw = str(record.level ?? record.severity ?? record.kind, '');
    const level: IssueLevel = /warn/i.test(raw) ? 'warning' : /info|note/i.test(raw) ? 'info' : /error|fatal|err/i.test(raw) ? 'error' : fallback;
    const path = typeof record.path === 'string' ? record.path : Array.isArray(record.path) ? record.path.filter((part) => typeof part === 'string' || typeof part === 'number').join('.') : '';
    return { level, message, ...(path ? { path } : {}) };
}

/**
 * Libraries report lint results in their own shapes (`string[]`, `{ok, errors, warnings}`, `{issues}`). The studio
 * shows one list whichever it gets, so a new shape never blanks the panel.
 */
export function normalizeIssues(result: unknown): StudioIssue[] {
    if (result === null || result === undefined || result === true) return [];
    if (Array.isArray(result)) return result.flatMap((entry) => issueFrom(entry, 'error') ?? []);
    if (typeof result === 'string') return result.trim() ? [{ level: /^ok\b/i.test(result) ? 'info' : 'error', message: result }] : [];
    if (typeof result !== 'object') return [{ level: 'info', message: String(result) }];
    const record = result as Record<string, unknown>;
    const issues: StudioIssue[] = [];
    const groups: Array<[string, IssueLevel]> = [['errors', 'error'], ['warnings', 'warning'], ['notes', 'info'], ['issues', 'error'], ['messages', 'info']];
    for (const [key, level] of groups) {
        const group = record[key];
        if (Array.isArray(group)) issues.push(...group.flatMap((entry) => issueFrom(entry, level) ?? []));
    }
    if (!issues.length) {
        const single = issueFrom(record);
        if (single) issues.push(single);
    }
    if (!issues.length && record.ok === false) issues.push({ level: 'error', message: 'The spec is not valid.' });
    if (!issues.length && record.valid === false) issues.push({ level: 'error', message: 'The spec is not valid.' });
    // Lint results often carry both `issues` and `errors`/`warnings`; show each problem once.
    const seen = new Set<string>();
    return issues.filter((issue) => {
        const key = `${issue.level}|${issue.path ?? ''}|${issue.message}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export function hasErrors(issues: readonly StudioIssue[]): boolean {
    return issues.some((issue) => issue.level === 'error');
}

// ---------------------------------------------------------------------------- skills
function yamlValue(value: string): string {
    return /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/.test(value) ? value : JSON.stringify(value);
}

export interface SkillFileInput {
    name?: unknown;
    description?: unknown;
    body?: unknown;
    dependencies?: unknown;
    enabled?: unknown;
}

/** The exact `SKILL.md` the platform expects: front matter (name, description, dependencies) and the body below. */
export function skillMarkdown(input: SkillFileInput): string {
    const name = str(input.name).trim() || 'Untitled skill';
    const description = str(input.description).trim();
    const dependencies = names(input.dependencies);
    const body = str(input.body).replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '');
    const front = ['---', `name: ${yamlValue(name)}`];
    if (description) front.push(`description: ${yamlValue(description)}`);
    // `enabled` is a platform toggle, not part of the skill file itself.
    if (dependencies.length) front.push('dependencies:', ...dependencies.map((dependency) => `  - ${yamlValue(dependency)}`));
    front.push('---');
    return `${front.join('\n')}\n\n${body}\n`;
}

export function skillFilename(key: string): string {
    return `${key.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'SKILL'}.SKILL.md`;
}

/** Browser download; a no-op when there is no DOM (tests, SSR). */
export function downloadText(filename: string, text: string, type = 'text/markdown;charset=utf-8'): void {
    if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

// ---------------------------------------------------------------------------- prompts
const PLACEHOLDER = /\{\{\s*([^{}|]*?)\s*(?:\|\s*default:([^{}]*))?\}\}/g;

export function promptKeys(body: string): string[] {
    const keys: string[] = [];
    for (const match of body.matchAll(PLACEHOLDER)) {
        const key = (match[1] ?? '').trim();
        if (key && !keys.includes(key)) keys.push(key);
    }
    return keys;
}

/** Substitute the preview values; an unknown key is left visible so it cannot be missed. */
export function renderPrompt(body: string, values: Readonly<Record<string, string>>): string {
    return body.replace(PLACEHOLDER, (raw, key: string, fallback: string | undefined) => {
        const value = values[key.trim()];
        return value !== undefined && value !== '' ? value : (fallback ?? raw);
    });
}

// -------------------------------------------------------------------------- workflows
export interface WorkflowEdge {
    from: string;
    to: string;
}

/** One edge per line, as `a -> b`; unreadable lines are ignored so a half-typed graph still previews. */
export function parseEdges(text: string): WorkflowEdge[] {
    return linesOf(text).flatMap((line) => {
        const match = /^(.+?)\s*(?:->|→|=>)\s*(.+)$/.exec(line);
        return match && match[1] && match[2] ? [{ from: match[1].trim(), to: match[2].trim() }] : [];
    });
}

export function formatEdges(edges: readonly WorkflowEdge[]): string {
    return edges.map((edge) => `${edge.from} -> ${edge.to}`).join('\n');
}

/** Topological levels of a DAG: every node appears once, after everything it depends on. Null when there is a cycle. */
export function topologicalLevels(nodes: readonly string[], edges: readonly WorkflowEdge[]): string[][] | null {
    const ids = [...new Set([...nodes, ...edges.flatMap((edge) => [edge.from, edge.to])])];
    const indegree = new Map(ids.map((id) => [id, 0]));
    const next = new Map(ids.map((id) => [id, [] as string[]]));
    for (const edge of edges) {
        if (!indegree.has(edge.from) || !indegree.has(edge.to) || edge.from === edge.to) continue;
        indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
        next.get(edge.from)?.push(edge.to);
    }
    const levels: string[][] = [];
    let ready = ids.filter((id) => (indegree.get(id) ?? 0) === 0).sort();
    let seen = 0;
    while (ready.length) {
        levels.push(ready);
        seen += ready.length;
        const following: string[] = [];
        for (const id of ready) for (const to of next.get(id) ?? []) {
            const left = (indegree.get(to) ?? 0) - 1;
            indegree.set(to, left);
            if (left === 0) following.push(to);
        }
        ready = [...new Set(following)].sort();
    }
    return seen === ids.length ? levels : null;
}

// ------------------------------------------------------------------------ experiments
export interface ExperimentVariant {
    name: string;
    percent: number;
}

/** `control = 50` per line. */
export function parseVariants(text: string): ExperimentVariant[] {
    return pairsOf(text).flatMap(({ name, value }) => {
        const percent = Number(value.replace('%', '').trim());
        return Number.isFinite(percent) && percent >= 0 ? [{ name, percent }] : [];
    });
}

export function percentageTotal(variants: readonly ExperimentVariant[]): number {
    return variants.reduce((sum, variant) => sum + variant.percent, 0);
}

/** FNV-1a: the same subject always lands in the same bucket, on any machine and in any language. */
export function hash32(text: string): number {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

export function assignmentBucket(subject: string): number {
    return hash32(subject) % 100;
}

/** Which variant a subject falls into, given the percentages; null when they do not add up to 100. */
export function assignVariant(subject: string, variants: readonly ExperimentVariant[]): ExperimentVariant | null {
    if (!subject.trim() || percentageTotal(variants) !== 100) return null;
    const bucket = assignmentBucket(subject);
    let top = 0;
    for (const variant of variants) {
        top += variant.percent;
        if (bucket < top) return variant;
    }
    return variants.at(-1) ?? null;
}

// ---------------------------------------------------------------------- capabilities
export interface CapabilityCheck {
    capability: string;
    available: boolean;
    reason: string;
}

/** Required capability names checked against the runtime's boolean flags; `unavailable` explains every false. */
export function capabilityMatrix(required: readonly string[], runtime: Readonly<Record<string, unknown>> | null | undefined): CapabilityCheck[] {
    const reasons = runtime && typeof runtime.unavailable === 'object' && runtime.unavailable ? (runtime.unavailable as Record<string, unknown>) : {};
    return [...new Set(required)].map((capability) => {
        const available = Boolean(runtime && runtime[capability] === true);
        return { capability, available, reason: available ? '' : str(reasons[capability], '') };
    });
}

export function missingCapabilities(checks: readonly CapabilityCheck[]): CapabilityCheck[] {
    return checks.filter((check) => !check.available);
}
