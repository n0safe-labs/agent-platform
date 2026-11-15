import type { HarnessVariable } from './spec';

/** A variable the compiler could not use, with a reason a person can act on. */
export interface HarnessVariableIssue {
    name: string;
    reason: string;
}

export type HarnessVariableValue = string | number | boolean;
export type HarnessVariableValues = Record<string, HarnessVariableValue>;

export interface ResolvedHarnessVariables {
    values: HarnessVariableValues;
    missing: HarnessVariableIssue[];
    invalid: HarnessVariableIssue[];
}

const PLACEHOLDER = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function coerce(
    variable: HarnessVariable,
    raw: unknown,
): { ok: true; value: HarnessVariableValue } | { ok: false; reason: string } {
    switch (variable.type) {
        case 'number': {
            if (isFiniteNumber(raw)) return { ok: true, value: raw };
            if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) {
                return { ok: true, value: Number(raw) };
            }
            return { ok: false, reason: `expected a number, got ${JSON.stringify(raw)}` };
        }
        case 'boolean': {
            if (typeof raw === 'boolean') return { ok: true, value: raw };
            if (raw === 'true') return { ok: true, value: true };
            if (raw === 'false') return { ok: true, value: false };
            return { ok: false, reason: `expected a boolean, got ${JSON.stringify(raw)}` };
        }
        case 'enum': {
            if (variable.options.length === 0) return { ok: false, reason: 'enum variable declares no options' };
            if (typeof raw !== 'string') return { ok: false, reason: `expected one of ${variable.options.join(', ')}` };
            if (!variable.options.includes(raw)) {
                return { ok: false, reason: `"${raw}" is not one of ${variable.options.join(', ')}` };
            }
            return { ok: true, value: raw };
        }
        case 'string':
        case 'text': {
            if (typeof raw !== 'string') return { ok: false, reason: `expected a string, got ${JSON.stringify(raw)}` };
            return { ok: true, value: raw };
        }
    }
}

/**
 * Resolve declared variables against caller-supplied values.
 * Required + no value + no default is `missing`; a value that does not fit the declared type is `invalid`.
 */
export function resolveHarnessVariables(
    definitions: readonly HarnessVariable[],
    provided: Record<string, unknown> = {},
): ResolvedHarnessVariables {
    const values: HarnessVariableValues = {};
    const missing: HarnessVariableIssue[] = [];
    const invalid: HarnessVariableIssue[] = [];

    for (const variable of definitions) {
        const supplied = provided[variable.name];
        const hasSupplied = supplied !== undefined && supplied !== null;
        const raw = hasSupplied ? supplied : variable.default;

        if (raw === null || raw === undefined) {
            if (variable.required) missing.push({ name: variable.name, reason: 'required variable has no value and no default' });
            continue;
        }

        const result = coerce(variable, raw);
        if (result.ok) {
            values[variable.name] = result.value;
        } else {
            invalid.push({ name: variable.name, reason: result.reason });
        }
    }

    return { values, missing, invalid };
}

/** Replace `{{name}}` placeholders; unresolved ones are reported and left in place so the preview shows the gap. */
export function renderHarnessPrompt(
    template: string,
    values: Readonly<Record<string, HarnessVariableValue>>,
): { text: string; missing: string[] } {
    const missing = new Set<string>();
    const text = template.replace(PLACEHOLDER, (_match, name: string) => {
        const value = values[name];
        if (value === undefined) {
            missing.add(name);
            return `{{${name}}}`;
        }
        return String(value);
    });
    return { text, missing: [...missing] };
}

/** Placeholder names a template references, in first-appearance order. */
export function promptVariableNames(template: string): string[] {
    const names: string[] = [];
    for (const match of template.matchAll(PLACEHOLDER)) {
        const name = match[1];
        if (name && !names.includes(name)) names.push(name);
    }
    return names;
}
