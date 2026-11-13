import { z } from 'zod';
import type { ConfigField } from './manifest';

/** One setting's value: text, a number, on/off, or a list of strings (a multiselect or a list). */
export type ConfigValue = string | number | boolean | string[];

/** Values as the operator edits them. Secrets are write-only: an empty/omitted secret means "unchanged". */
export type ConfigValues = Record<string, ConfigValue | undefined>;

export interface ConfigIssue {
    key: string;
    message: string;
}

/** Facts a provider really knows about a model; a fact that is absent is unknown, not false. */
export interface ModelFacts {
    reasoning?: boolean;
    reasoningEfforts?: string[];
    contextWindow?: number;
    tools?: boolean;
    vision?: boolean;
    description?: string;
}

/** One valid value of a setting with dynamic options. */
export interface FieldOption {
    value: string;
    label: string;
    hint?: string;
    /** A heading the picker lists it under (an organisation, a provider). */
    group?: string;
    /** Model settings: what is known about the model. */
    facts?: ModelFacts;
}

export interface FieldOptionsResult {
    options: FieldOption[];
    /** Why the list could not be produced; the options may still hold what was found. */
    error?: string;
}

/** The optional hook every kind of plugin may have; `PluginsController.fieldOptions` calls it. */
export interface FieldOptionsCapable {
    fieldOptions?(ctx: import('./context').PluginContext, key: string, query?: string): Promise<FieldOptionsResult>;
}

/** The dynamic-options attribute of a field, wherever its kind keeps it (`options` on text/list, `dynamicOptions` on select/multiselect). */
export function dynamicOptionsOf(field: ConfigField): { search: boolean; allowCustom: boolean } | null {
    const raw = field.type === 'text' || field.type === 'list' ? field.options : field.type === 'select' || field.type === 'multiselect' ? field.dynamicOptions : undefined;
    if (!raw || (raw as { from?: string }).from !== 'dynamic') return null;
    const own = raw as { search?: boolean; allowCustom?: boolean };
    return { search: own.search ?? false, allowCustom: own.allowCustom ?? (field.type === 'text' || field.type === 'list') };
}

/** Optional knowledge about the live option lists, supplied by callers that have them. */
export interface ValidateContext {
    secretsSet: readonly string[];
    /** The values currently listed for a dynamic field, by key. A field with `allowCustom: false` is checked against it. */
    listed?: Readonly<Record<string, readonly string[]>>;
    /** What is stored today: a stored value that is no longer listed only warns. */
    stored?: Readonly<Record<string, unknown>>;
}

export function fieldDefault(field: ConfigField): ConfigValue | undefined {
    return 'default' in field ? (field.default as ConfigValue | undefined) : undefined;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** A regular expression from a manifest, or null when it is not valid (a bad pattern must never block the whole form). */
function compile(pattern: string | undefined): RegExp | null {
    if (!pattern) return null;
    try {
        return new RegExp(`^(?:${pattern})$`);
    } catch {
        return null;
    }
}

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

/**
 * Validate operator input against a manifest's fields. Unknown keys are rejected (a typo must not silently
 * save nothing). `existing` tells which required secrets are already stored. The same rules run in the dashboard (as the
 * operator edits) and on save, so a value that passes one passes the other.
 */
export function validateConfig(
    fields: readonly ConfigField[],
    input: Record<string, unknown>,
    existing: ValidateContext = { secretsSet: [] },
): { ok: true; values: ConfigValues; warnings?: ConfigIssue[] } | { ok: false; issues: ConfigIssue[]; warnings?: ConfigIssue[] } {
    const issues: ConfigIssue[] = [];
    const warnings: ConfigIssue[] = [];
    /**
     * A value of a field with dynamic options that is not in the live list: refused when the field does not allow custom values
     * (unless it is what is stored already: the list may have changed since), otherwise accepted.
     */
    const checkListed = (field: ConfigField, entries: readonly string[], fail: (message: string) => void): void => {
        const dynamic = dynamicOptionsOf(field);
        const listed = existing.listed?.[field.key];
        if (!dynamic || !listed) return;
        const storedRaw = existing.stored?.[field.key];
        const stored = Array.isArray(storedRaw) ? storedRaw : storedRaw === undefined ? [] : [storedRaw];
        for (const entry of entries) {
            if (listed.includes(entry)) continue;
            if (stored.includes(entry)) warnings.push({ key: field.key, message: `“${entry}” is not in the list any more` });
            else if (!dynamic.allowCustom) fail(`“${entry}” is not one of the available options`);
        }
    };
    const values: ConfigValues = {};
    const known = new Set(fields.map((field) => field.key));
    for (const key of Object.keys(input)) {
        if (!known.has(key)) issues.push({ key, message: 'Unknown setting' });
    }

    for (const field of fields) {
        const raw = input[field.key];
        const missing = isBlank(raw);
        const fail = (message: string) => issues.push({ key: field.key, message });
        switch (field.type) {
            case 'secret': {
                if (missing) {
                    if (field.required && !existing.secretsSet.includes(field.key)) fail('Required');
                    break; // unchanged
                }
                if (typeof raw !== 'string' || raw.length < 4 || raw.length > 4096 || /\s/.test(raw)) {
                    fail('Invalid value');
                    break;
                }
                values[field.key] = raw;
                break;
            }
            case 'url': {
                const value = missing ? field.default : raw;
                if (value === undefined) {
                    if (field.required) fail('Required');
                    break;
                }
                if (typeof value !== 'string' || !isHttpUrl(value)) {
                    fail('Must be an http(s) URL');
                    break;
                }
                if (field.httpsOnly && new URL(value).protocol !== 'https:' && !LOCAL_HOSTS.has(new URL(value).hostname)) {
                    fail('Must be an https URL');
                    break;
                }
                values[field.key] = value.replace(/\/+$/, '');
                break;
            }
            case 'text': {
                const value = missing ? field.default : raw;
                if (value === undefined) {
                    if (field.required) fail('Required');
                    break;
                }
                if (typeof value !== 'string') {
                    fail('Must be text');
                    break;
                }
                if (value.length > (field.maxLength ?? 200)) {
                    fail(`Too long (at most ${field.maxLength ?? 200} characters)`);
                    break;
                }
                if (field.minLength && value.length < field.minLength) {
                    fail(`Too short (at least ${field.minLength} characters)`);
                    break;
                }
                const pattern = compile(field.pattern);
                if (value && pattern && !pattern.test(value)) {
                    fail(field.patternHint ?? 'Not in the expected format');
                    break;
                }
                if (value) {
                    const before = issues.length;
                    checkListed(field, [value], fail);
                    if (issues.length > before) break;
                }
                values[field.key] = value;
                break;
            }
            case 'select': {
                const value = missing ? field.default : raw;
                if (value === undefined) {
                    if (field.required) fail('Required');
                    break;
                }
                const inStatic = typeof value === 'string' && field.options.some((option) => option.value === value);
                if (typeof value !== 'string' || (!inStatic && !dynamicOptionsOf(field))) {
                    fail('Not one of the allowed options');
                    break;
                }
                if (!inStatic) {
                    const before = issues.length;
                    checkListed(field, [value], fail);
                    if (issues.length > before) break;
                }
                values[field.key] = value;
                break;
            }
            case 'multiselect': {
                const value = raw === undefined || raw === null ? field.default : raw;
                if (value === undefined) {
                    if (field.required) fail('Choose at least one');
                    break;
                }
                if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
                    fail('Must be a list of options');
                    break;
                }
                const chosen = [...new Set(value as string[])];
                const dynamicChoice = dynamicOptionsOf(field);
                const stray = dynamicChoice ? undefined : chosen.find((entry) => !field.options.some((option) => option.value === entry));
                if (dynamicChoice) {
                    const before = issues.length;
                    checkListed(field, chosen.filter((entry) => !field.options.some((option) => option.value === entry)), fail);
                    if (issues.length > before) break;
                }
                if (stray !== undefined) {
                    fail(`“${stray}” is not one of the allowed options`);
                    break;
                }
                if (field.required && !chosen.length) {
                    fail('Choose at least one');
                    break;
                }
                if (field.minItems && chosen.length < field.minItems) {
                    fail(`Choose at least ${field.minItems}`);
                    break;
                }
                if (field.maxItems && chosen.length > field.maxItems) {
                    fail(`Choose at most ${field.maxItems}`);
                    break;
                }
                values[field.key] = chosen;
                break;
            }
            case 'toggle': {
                const value = missing ? field.default : raw;
                if (value === undefined) break;
                if (typeof value !== 'boolean') {
                    fail('Must be on or off');
                    break;
                }
                values[field.key] = value;
                break;
            }
            case 'number': {
                const value = missing ? field.default : raw;
                if (value === undefined) {
                    if (field.required) fail('Required');
                    break;
                }
                // The dashboard sends numbers; a script may send "30".
                const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
                if (!Number.isFinite(parsed)) {
                    fail('Must be a number');
                    break;
                }
                const whole = field.integer ?? Number.isInteger(field.step ?? 1);
                if (whole && !Number.isInteger(parsed)) {
                    fail('Must be a whole number');
                    break;
                }
                if (parsed < field.min || parsed > field.max) {
                    fail(`Must be between ${field.min} and ${field.max}${field.unit ? ` ${field.unit}` : ''}`);
                    break;
                }
                values[field.key] = parsed;
                break;
            }
            case 'list': {
                const value = raw === undefined || raw === null ? field.default : raw;
                if (value === undefined) {
                    if (field.required) fail('Add at least one');
                    break;
                }
                if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
                    fail('Must be a list');
                    break;
                }
                const items: string[] = [];
                for (const entry of value as string[]) {
                    const item = entry.trim();
                    if (item && !items.some((other) => other.toLowerCase() === item.toLowerCase())) items.push(item);
                }
                if (field.required && !items.length) {
                    fail('Add at least one');
                    break;
                }
                if (items.length > (field.maxItems ?? 100)) {
                    fail(`At most ${field.maxItems ?? 100} entries`);
                    break;
                }
                const pattern = compile(field.itemPattern);
                const bad = items.find((item) => item.length > (field.itemMaxLength ?? 200) || (pattern ? !pattern.test(item) : false));
                if (bad !== undefined) {
                    fail(`“${bad.slice(0, 40)}”: ${bad.length > (field.itemMaxLength ?? 200) ? 'too long' : (field.itemHint ?? 'not in the expected format')}`);
                    break;
                }
                {
                    const before = issues.length;
                    checkListed(field, items, fail);
                    if (issues.length > before) break;
                }
                values[field.key] = items;
                break;
            }
        }
    }
    const extra = warnings.length ? { warnings } : {};
    return issues.length ? { ok: false, issues, ...extra } : { ok: true, values, ...extra };
}

export function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
    } catch {
        return false;
    }
}

/** Zod view of the same rules, for plugin authors who want to parse their own resolved config. */
export function configSchemaFor(fields: readonly ConfigField[]) {
    const shape: Record<string, z.ZodType> = {};
    for (const field of fields) {
        switch (field.type) {
            case 'toggle':
                shape[field.key] = z.boolean().optional();
                break;
            case 'number':
                shape[field.key] = z.number().min(field.min).max(field.max).optional();
                break;
            case 'multiselect':
                if (dynamicOptionsOf(field)) shape[field.key] = z.array(z.string()).optional();
                else shape[field.key] = z.array(z.enum(field.options.map((o) => o.value) as [string, ...string[]])).optional();
                break;
            case 'list':
                shape[field.key] = z.array(z.string()).optional();
                break;
            case 'select':
                if (dynamicOptionsOf(field)) shape[field.key] = z.string().optional();
                else shape[field.key] = z.enum(field.options.map((o) => o.value) as [string, ...string[]]).optional();
                break;
            default:
                shape[field.key] = z.string().optional();
        }
    }
    return z.object(shape);
}
