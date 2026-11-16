import type { HarnessVariable, HarnessVariableType } from './spec';
import { promptVariableNames } from './variables';

export interface HarnessVariableInferenceInput {
    /** A parsed JSON sample: the shape one run receives. */
    sample?: unknown;
    /** Prompt text; every `{{name}}` placeholder becomes a variable. */
    prompt?: string;
}

export interface HarnessVariableInferenceResult {
    variables: HarnessVariable[];
    warnings: string[];
}

const MAX_FLATTEN_DEPTH = 3;
const ENUM_OPTION_LIMIT = 12;
const SHORT_STRING = 120;
const DEFAULT_MAX_CHARS = 500;

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** `user.name` -> `user_name`; the harness schema only accepts identifiers. */
function sanitizeName(raw: string): string {
    return raw
        .trim()
        .replace(/[^a-zA-Z0-9_]+/g, '_')
        .replace(/^[^a-zA-Z_]+/, '')
        .replace(/_+/g, '_')
        .slice(0, 64);
}

function variable(
    name: string,
    type: HarnessVariableType,
    options: Partial<Pick<HarnessVariable, 'required' | 'default' | 'options' | 'description'>> = {},
): HarnessVariable {
    const fallback = options.default ?? null;
    return {
        name,
        type,
        required: options.required ?? fallback === null,
        default: fallback,
        options: options.options ?? [],
        description: options.description ?? '',
    };
}

function clip(text: string): string {
    return text.length <= DEFAULT_MAX_CHARS ? text : `${text.slice(0, DEFAULT_MAX_CHARS - 1)}…`;
}

/** Walk objects (not arrays) into `a_b_c` leaves; arrays and scalars stay whole at their parent key. */
function flatten(value: unknown, prefix: string, depth: number, out: Array<{ name: string; value: unknown }>, warnings: string[]): void {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const entries = Object.entries(value as Record<string, unknown>);
        if (entries.length === 0 && prefix) {
            out.push({ name: prefix, value });
            return;
        }
        if (depth >= MAX_FLATTEN_DEPTH) {
            if (prefix) {
                out.push({ name: prefix, value });
                warnings.push(`"${prefix}" is nested deeper than ${MAX_FLATTEN_DEPTH} levels; it is kept as one variable`);
            }
            return;
        }
        for (const [key, entry] of entries) {
            const name = prefix ? `${prefix}_${key}` : key;
            flatten(entry, name, depth + 1, out, warnings);
        }
        return;
    }
    if (prefix) out.push({ name: prefix, value });
}

function inferFromValue(raw: unknown): HarnessVariable {
    if (raw === null || raw === undefined) {
        return variable('', 'string', { required: true, description: 'The sample value was null; supply a value.' });
    }
    if (typeof raw === 'boolean') return variable('', 'boolean', { default: raw, description: 'Inferred from the JSON sample.' });
    if (typeof raw === 'number') return variable('', 'number', { default: raw, description: 'Inferred from the JSON sample.' });
    if (typeof raw === 'string') {
        const type: HarnessVariableType = raw.includes('\n') || raw.length > SHORT_STRING ? 'text' : 'string';
        return variable('', type, { default: clip(raw), description: 'Inferred from the JSON sample.' });
    }
    if (Array.isArray(raw)) {
        const strings = raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '');
        const options = [...new Set(strings)];
        if (strings.length === raw.length && raw.length > 0 && options.length <= ENUM_OPTION_LIMIT && options.every((option) => option.length <= 40)) {
            return variable('', 'enum', {
                default: options[0] ?? null,
                options,
                description: 'Sampled values; edit the options to widen the choice.',
            });
        }
        return variable('', 'text', {
            default: clip(JSON.stringify(raw) ?? ''),
            description: 'No array type in a harness variable; kept as JSON text.',
        });
    }
    return variable('', 'text', {
        default: clip(JSON.stringify(raw) ?? ''),
        description: 'Kept as JSON text.',
    });
}

/**
 * Infer a harness variable list from a JSON sample and/or a prompt.
 * The sample yields typed defaults; the prompt yields the placeholders that have no default.
 */
export function inferHarnessVariables(input: HarnessVariableInferenceInput): HarnessVariableInferenceResult {
    const variables: HarnessVariable[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();

    const push = (name: string, inferred: HarnessVariable, source: string): void => {
        const safe = sanitizeName(name);
        if (!safe) {
            warnings.push(`${source} produced an empty variable name and was skipped`);
            return;
        }
        if (!IDENTIFIER.test(safe)) {
            warnings.push(`"${name}" cannot become a variable name; skipped`);
            return;
        }
        if (seen.has(safe)) {
            warnings.push(`"${safe}" appears more than once; the first value is kept`);
            return;
        }
        seen.add(safe);
        variables.push({ ...inferred, name: safe });
    };

    if (input.sample !== undefined && input.sample !== null) {
        if (!input.sample || typeof input.sample !== 'object' || Array.isArray(input.sample)) {
            warnings.push('the sample must be a JSON object; it was ignored');
        } else {
            const leaves: Array<{ name: string; value: unknown }> = [];
            flatten(input.sample, '', 0, leaves, warnings);
            if (leaves.length === 0) warnings.push('the sample has no keys to infer from');
            for (const leaf of leaves) push(leaf.name, inferFromValue(leaf.value), 'sample');
        }
    }

    if (input.prompt && input.prompt.trim() !== '') {
        const placeholders = promptVariableNames(input.prompt);
        if (placeholders.length === 0) warnings.push('the prompt has no {{placeholder}} to infer from');
        for (const name of placeholders) {
            push(
                name,
                variable(name, 'string', {
                    required: true,
                    default: null,
                    description: 'Referenced by a {{placeholder}} in the prompt.',
                }),
                'prompt',
            );
        }
    }

    if (variables.length === 0 && warnings.length === 0) {
        warnings.push('nothing to infer: supply a JSON sample, a prompt with {{placeholders}}, or both');
    }

    return { variables, warnings };
}
