/** Playbooks as the dashboard handles them: grouping, searching, the run form and the editor's checks. Pure helpers, no UI. */
import type { PlaybookInput, PlaybookVariable, PlaybookView } from '@agent-platform/api-contracts';

export type PlaybookMode = PlaybookView['mode'];
export type VariableType = PlaybookVariable['type'];

export const MODE_LABEL: Record<PlaybookMode, string> = { review: 'Review', test: 'Test', investigate: 'Investigate' };

export const VARIABLE_TYPES: Array<{ value: VariableType; label: string; hint: string }> = [
    { value: 'text', label: 'Short text', hint: 'One line.' },
    { value: 'multiline', label: 'Long text', hint: 'Several lines; shown to the agent in its own block.' },
    { value: 'repository', label: 'Repository', hint: 'Picked from the connected repositories.' },
    { value: 'pull_request', label: 'Pull request', hint: 'Picked from a repository’s pull requests, or a link.' },
    { value: 'environment', label: 'Environment', hint: 'Picked from the registered environments.' },
    { value: 'select', label: 'Choice', hint: 'One of the options you list.' },
    { value: 'number', label: 'Number', hint: 'A whole or decimal number.' },
];

export const MAX_INSTRUCTION = 6000;
export const MAX_VARIABLES = 20;

export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
const PLACEHOLDER = /\{\{\s*([^{}|]*?)\s*(?:\|\s*default:([^{}]*))?\}\}/g;
const ANY_BRACES = /\{\{[^{}]*\}\}/g;

/** The keys a template uses, in order of first appearance. */
export function extractKeys(template: string): string[] {
    const keys: string[] = [];
    for (const match of template.matchAll(PLACEHOLDER)) {
        const key = match[1] ?? '';
        if (KEY_PATTERN.test(key) && !keys.includes(key)) keys.push(key);
    }
    return keys;
}

export interface TemplateIssues {
    /** Used in the template, declared nowhere: stops saving. */
    unknown: string[];
    /** `{{ ... }}` that is not a plain key: stops saving. */
    malformed: string[];
    /** Declared, never used: a warning. */
    unused: string[];
}

export function templateIssues(template: string, variables: ReadonlyArray<{ key: string }>): TemplateIssues {
    const declared = variables.map((variable) => variable.key);
    const used = extractKeys(template);
    const good = new Set([...template.matchAll(PLACEHOLDER)].filter((match) => KEY_PATTERN.test(match[1] ?? '')).map((match) => match[0]));
    return {
        unknown: used.filter((key) => !declared.includes(key)),
        malformed: [...new Set((template.match(ANY_BRACES) ?? []).filter((raw) => !good.has(raw)))],
        unused: declared.filter((key) => key && !used.includes(key)),
    };
}

/** `text` with `{{key}}` put at the caret (or replacing the selection); returns the new text and where the caret goes. */
export function insertPlaceholder(text: string, key: string, start: number, end = start): { text: string; caret: number } {
    const from = Math.max(0, Math.min(start, text.length));
    const to = Math.max(from, Math.min(end, text.length));
    const token = `{{${key}}}`;
    return { text: text.slice(0, from) + token + text.slice(to), caret: from + token.length };
}

/** A variable key written from a label: "Pull request" becomes pull_request. */
export function keyFromLabel(label: string, taken: readonly string[] = []): string {
    let base = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
    if (!base || !/^[a-z]/.test(base)) base = `v_${base}`.replace(/_$/, '') || 'value';
    if (!taken.includes(base)) return base;
    for (let n = 2; ; n++) if (!taken.includes(`${base}_${n}`)) return `${base}_${n}`;
}

export function emptyVariable(taken: readonly string[] = []): PlaybookVariable {
    return { key: keyFromLabel('value', taken), label: 'Value', type: 'text', required: false, default: null, options: [], help: '' };
}

/** Moves one item; out-of-range moves leave the list as it is. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
    if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return [...items];
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item as T);
    return next;
}

/** Options typed one per line or separated by commas; empty and repeated ones dropped. */
export function parseOptions(text: string): string[] {
    return [...new Set(text.split(/[\n,]+/).map((option) => option.trim()).filter(Boolean))].slice(0, 30);
}

// ------------------------------------------------------------------ the gallery
export function searchPlaybooks<T extends Pick<PlaybookView, 'name' | 'description' | 'category' | 'slug'>>(playbooks: readonly T[], query: string): T[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [...playbooks];
    return playbooks.filter((playbook) => {
        const haystack = `${playbook.name} ${playbook.description} ${playbook.category} ${playbook.slug}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
    });
}

/** By category, in alphabetical order; "General" and custom ones keep their own group. Names are sorted inside. */
export function groupByCategory<T extends Pick<PlaybookView, 'name' | 'category'>>(playbooks: readonly T[]): Array<{ category: string; items: T[] }> {
    const groups = new Map<string, T[]>();
    for (const playbook of playbooks) groups.set(playbook.category, [...(groups.get(playbook.category) ?? []), playbook]);
    return [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([category, items]) => ({ category, items: [...items].sort((a, b) => a.name.localeCompare(b.name)) }));
}

// ------------------------------------------------------------------- running
/** The values a form starts with: each variable's default. */
export function initialValues(variables: readonly PlaybookVariable[]): Record<string, string> {
    const values: Record<string, string> = {};
    for (const variable of variables) values[variable.key] = variable.default ?? '';
    return values;
}

/** Only the filled-in values, trimmed, ready to send. */
export function cleanValues(variables: readonly PlaybookVariable[], values: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const variable of variables) {
        const value = (values[variable.key] ?? '').trim();
        if (value) out[variable.key] = value;
    }
    return out;
}

/** What is wrong with the values, by variable key; empty when the run can start. */
export function valueErrors(variables: readonly PlaybookVariable[], values: Record<string, string>): Record<string, string> {
    const errors: Record<string, string> = {};
    for (const variable of variables) {
        const value = (values[variable.key] ?? '').trim();
        if (!value) {
            if (variable.required) errors[variable.key] = 'Required.';
            continue;
        }
        if (variable.type === 'number' && !/^-?\d+(\.\d+)?$/.test(value)) errors[variable.key] = 'Enter a number.';
        else if (variable.type === 'select' && variable.options.length && !variable.options.includes(value)) errors[variable.key] = 'Pick one of the options.';
        else if (variable.type === 'repository' && !/^(?:[A-Za-z0-9_-]+:)?[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/.test(value)) errors[variable.key] = 'Write it as owner/name.';
        else if (variable.type === 'pull_request' && !/^https?:\/\//i.test(value) && !/^.+#\d+$/.test(value)) errors[variable.key] = 'Pick one, or write owner/name#123 or paste a link.';
    }
    return errors;
}

/** `owner/name#12` from a repository and a pull request number. */
export function pullRequestRef(repository: string, number: number): string {
    return `${repository.trim()}#${number}`;
}

/** The repository a pull request value belongs to (`owner/name#12` gives owner/name); '' for a link or nothing. */
export function repositoryOfPullRequest(value: string): string {
    return /^(.+?)#\d+$/.exec(value.trim())?.[1] ?? '';
}

/** The value a repository picker stores: with the platform in front when several platforms are connected. */
export function repositoryValue(place: { platform: string; id: string }, severalPlatforms: boolean): string {
    return severalPlatforms ? `${place.platform}:${place.id}` : place.id;
}

// ------------------------------------------------------------------- editing
export interface PlaybookDraft {
    id: string | null;
    name: string;
    description: string;
    category: string;
    icon: string;
    mode: PlaybookMode;
    instruction: string;
    variables: PlaybookVariable[];
    targetVariable: string;
    environmentVariable: string;
    scope: string;
    enabled: boolean;
}

export function newDraft(): PlaybookDraft {
    return { id: null, name: '', description: '', category: 'General', icon: '', mode: 'investigate', instruction: '', variables: [], targetVariable: '', environmentVariable: '', scope: 'global', enabled: true };
}

export function draftOf(playbook: PlaybookView): PlaybookDraft {
    return {
        id: playbook.id,
        name: playbook.name,
        description: playbook.description,
        category: playbook.category,
        icon: playbook.icon ?? '',
        mode: playbook.mode,
        instruction: playbook.instruction,
        variables: playbook.variables.map((variable) => ({ ...variable, options: [...variable.options] })),
        targetVariable: playbook.targetVariable ?? '',
        environmentVariable: playbook.environmentVariable ?? '',
        scope: playbook.scope,
        enabled: playbook.enabled,
    };
}

/** Why the draft cannot be saved, in words; null when it can. */
export function draftProblem(draft: PlaybookDraft): string | null {
    if (draft.name.trim().length < 2) return 'Give the playbook a name.';
    if (!draft.instruction.trim()) return 'Write the instruction.';
    if (draft.instruction.length > MAX_INSTRUCTION) return `The instruction is too long (${MAX_INSTRUCTION} characters at most).`;
    const seen = new Set<string>();
    for (const variable of draft.variables) {
        if (!KEY_PATTERN.test(variable.key)) return `“${variable.key || '(empty)'}” is not a valid key: lower-case letters, digits and underscores, starting with a letter.`;
        if (seen.has(variable.key)) return `The key “${variable.key}” is used twice.`;
        seen.add(variable.key);
        if (!variable.label.trim()) return `Give “${variable.key}” a label.`;
        if (variable.type === 'select' && !variable.options.length) return `“${variable.label}” is a choice: list its options.`;
    }
    const issues = templateIssues(draft.instruction, draft.variables);
    if (issues.malformed.length) return `Only plain {{key}} placeholders are allowed, not ${issues.malformed[0]}.`;
    if (issues.unknown.length) return `The instruction uses ${issues.unknown.map((key) => `{{${key}}}`).join(', ')}, which ${issues.unknown.length === 1 ? 'is' : 'are'} not declared as variables.`;
    if (draft.targetVariable && !draft.variables.some((variable) => variable.key === draft.targetVariable && (variable.type === 'repository' || variable.type === 'pull_request'))) return 'The target must be a repository or pull request variable.';
    if (draft.environmentVariable && !draft.variables.some((variable) => variable.key === draft.environmentVariable && variable.type === 'environment')) return 'The environment must be an environment variable.';
    return null;
}

export function draftToInput(draft: PlaybookDraft): PlaybookInput {
    return {
        name: draft.name.trim(),
        description: draft.description.trim(),
        category: draft.category.trim() || 'General',
        icon: draft.icon.trim() || null,
        mode: draft.mode,
        instruction: draft.instruction,
        variables: draft.variables.map((variable) => ({ ...variable, label: variable.label.trim(), default: variable.default?.trim() ? variable.default : null, options: variable.type === 'select' ? variable.options : [] })),
        targetVariable: draft.targetVariable || null,
        environmentVariable: draft.environmentVariable || null,
        scope: draft.scope.trim() || 'global',
        enabled: draft.enabled,
    };
}
