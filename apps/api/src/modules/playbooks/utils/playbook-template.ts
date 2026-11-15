/**
 * Playbook templates: `{{key}}` substitution and nothing else (no expressions, no code, no loops). `{{key|default:foo}}` gives a
 * fallback when the person left the value empty. Pure functions, no I/O.
 */

export const MAX_VALUE_CHARS = 2000;
export const MAX_RENDERED_CHARS = 8000;
export const MAX_TEMPLATE_CHARS = 6000;

export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

/** `{{ key }}` or `{{ key | default: text }}`. */
const PLACEHOLDER = /\{\{\s*([^{}|]*?)\s*(?:\|\s*default:([^{}]*))?\}\}/g;
const ANY_BRACES = /\{\{[^{}]*\}\}/g;

export interface TemplateVariable {
    key: string;
    type: string;
    required: boolean;
    default: string | null;
}

export interface Placeholder {
    key: string;
    fallback: string | null;
    raw: string;
}

/** Every well-formed placeholder, in order of appearance (repeats included). */
export function placeholders(template: string): Placeholder[] {
    const found: Placeholder[] = [];
    for (const match of template.matchAll(PLACEHOLDER)) {
        const key = match[1] ?? '';
        if (!KEY_PATTERN.test(key)) continue;
        found.push({ key, fallback: match[2] === undefined ? null : match[2].trim(), raw: match[0] });
    }
    return found;
}

/** The distinct keys a template uses, in order of first appearance. */
export function extractKeys(template: string): string[] {
    return [...new Set(placeholders(template).map((entry) => entry.key))];
}

/** `{{ ... }}` blocks that are not a plain key (expressions, filters, nested braces): refused at save time. */
export function malformedPlaceholders(template: string): string[] {
    const good = new Set(placeholders(template).map((entry) => entry.raw));
    return [...new Set((template.match(ANY_BRACES) ?? []).filter((raw) => !good.has(raw)))];
}

export interface TemplateProblems {
    unknown: string[];
    malformed: string[];
    /** Variables declared but not used by the template (a warning, not an error). */
    unused: string[];
}

export function validateTemplate(template: string, variables: ReadonlyArray<{ key: string }>): TemplateProblems {
    const declared = new Set(variables.map((variable) => variable.key));
    const used = extractKeys(template);
    return {
        unknown: used.filter((key) => !declared.has(key)),
        malformed: malformedPlaceholders(template),
        unused: [...declared].filter((key) => !used.includes(key)),
    };
}

/** The first error that stops a save, in words; null when the template is acceptable. */
export function templateError(template: string, variables: ReadonlyArray<{ key: string }>): string | null {
    if (!template.trim()) return 'The instruction is empty.';
    if (template.length > MAX_TEMPLATE_CHARS) return `The instruction is too long (${MAX_TEMPLATE_CHARS} characters at most).`;
    const problems = validateTemplate(template, variables);
    if (problems.malformed.length) return `Only plain {{key}} placeholders are allowed, not ${problems.malformed.slice(0, 3).join(', ')}.`;
    if (problems.unknown.length) return `Unknown variable${problems.unknown.length === 1 ? '' : 's'}: ${problems.unknown.map((key) => `{{${key}}}`).join(', ')}. Declare ${problems.unknown.length === 1 ? 'it' : 'them'} or remove ${problems.unknown.length === 1 ? 'it' : 'them'}.`;
    return null;
}

// Control characters other than tab and new line.
// eslint-disable-next-line no-control-regex
const CONTROL = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]', 'g');

/** A value as it is used: control and bidi characters gone, trimmed, capped. Single-line types lose their new lines. */
export function cleanValue(value: unknown, type = 'text'): string {
    const text = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
    let out = text.replace(/\r\n?/g, '\n').replace(CONTROL, '');
    if (type !== 'multiline') out = out.replace(/\s*\n\s*/g, ' ').replace(/\t/g, ' ');
    return out.trim().slice(0, MAX_VALUE_CHARS).trim();
}

/** A multi-line value, fenced so nothing in it can read as part of the instructions around it. */
export function fenced(value: string): string {
    const longest = Math.max(0, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return `\n${fence}text\n${value}\n${fence}\n`;
}

export interface RenderResult {
    text: string;
    /** Required variables with no value, by key. */
    missing: string[];
    truncated: boolean;
}

/**
 * Fills the template in one pass: a value that itself contains `{{x}}` is never substituted again. Values are cleaned; a value
 * with several lines (or from a multi-line variable) is put in a fenced block.
 */
export function renderTemplate(template: string, variables: readonly TemplateVariable[], values: Record<string, unknown>): RenderResult {
    const byKey = new Map(variables.map((variable) => [variable.key, variable]));
    const missing = new Set<string>();

    const resolve = (key: string, fallback: string | null): string | null => {
        const variable = byKey.get(key);
        const given = cleanValue(Object.prototype.hasOwnProperty.call(values, key) ? values[key] : '', variable?.type);
        if (given) return given;
        if (fallback) return cleanValue(fallback, variable?.type);
        if (variable?.default) return cleanValue(variable.default, variable.type);
        return null;
    };

    // A required variable counts as missing even if the template never mentions it.
    const inline = new Map<string, string>();
    for (const entry of placeholders(template)) if (entry.fallback) inline.set(entry.key, entry.fallback);
    for (const variable of variables) if (variable.required && resolve(variable.key, inline.get(variable.key) ?? null) === null) missing.add(variable.key);

    let text = template.replace(PLACEHOLDER, (raw, rawKey: string, fallback: string | undefined) => {
        const key = rawKey ?? '';
        if (!KEY_PATTERN.test(key)) return raw;
        const value = resolve(key, fallback === undefined ? null : fallback.trim());
        if (value === null) return '(not given)';
        const variable = byKey.get(key);
        return variable?.type === 'multiline' || value.includes('\n') ? fenced(value) : value;
    });
    text = text.trim();

    let truncated = false;
    if (text.length > MAX_RENDERED_CHARS) {
        text = `${text.slice(0, MAX_RENDERED_CHARS - 40).trimEnd()}\n[…cut: the instruction was too long]`;
        truncated = true;
    }
    return { text, missing: [...missing], truncated };
}
