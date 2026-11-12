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
    existing: { secretsSet: readonly string[] } = { secretsSet: [] },
): { ok: true; values: ConfigValues } | { ok: false; issues: ConfigIssue[] } {
    const issues: ConfigIssue[] = [];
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
                values[field.key] = value;
                break;
            }
            case 'select': {
                const value = missing ? field.default : raw;
                if (value === undefined) {
                    if (field.required) fail('Required');
                    break;
                }
                if (typeof value !== 'string' || !field.options.some((option) => option.value === value)) {
                    fail('Not one of the allowed options');
                    break;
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
                const stray = chosen.find((entry) => !field.options.some((option) => option.value === entry));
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
                values[field.key] = items;
                break;
            }
        }
    }
    return issues.length ? { ok: false, issues } : { ok: true, values };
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
                shape[field.key] = z.array(z.enum(field.options.map((o) => o.value) as [string, ...string[]])).optional();
                break;
            case 'list':
                shape[field.key] = z.array(z.string()).optional();
                break;
            case 'select':
                shape[field.key] = z.enum(field.options.map((o) => o.value) as [string, ...string[]]).optional();
                break;
            default:
                shape[field.key] = z.string().optional();
        }
    }
    return z.object(shape);
}
