/**
 * Typed start form: turns the inputs a stored workflow document declares into form fields and back into the
 * `workflowRuns.start` inputs object. Pure helpers, no React and no fetch.
 */
import { workflowInputSchema } from '@agent-platform/api-contracts';
import type { WorkflowInput } from '@agent-platform/api-contracts';

export interface StartField {
    key: string;
    label: string;
    type: WorkflowInput['type'];
    required: boolean;
    options: string[];
    description: string;
    default: unknown;
}

/** Declarations the schema rejects are skipped; the dialog then shows no field for them. */
export function startFields(data: Record<string, unknown> | null | undefined): StartField[] {
    if (!Array.isArray(data?.inputs)) return [];
    return data.inputs.flatMap((entry) => {
        const parsed = workflowInputSchema.safeParse(entry);
        if (!parsed.success) return [];
        const input = parsed.data;
        return [{
            key: input.key,
            label: input.label || input.key,
            type: input.type,
            required: input.required,
            options: input.options,
            description: input.description,
            default: input.default,
        }];
    });
}

/** Form state for a field: text for everything but booleans; defaults printed as JSON when they are objects. */
export type StartValue = string | boolean;

export function initialValues(fields: readonly StartField[]): Record<string, StartValue> {
    const values: Record<string, StartValue> = {};
    for (const field of fields) {
        if (field.type === 'boolean') {
            values[field.key] = field.default === true;
            continue;
        }
        values[field.key] = field.default === null || field.default === undefined
            ? ''
            : typeof field.default === 'string' ? field.default : JSON.stringify(field.default);
    }
    return values;
}

/** Raw JSON inputs back into form state, so switching from the escape hatch to the form keeps valid edits. */
export function valuesFromInputs(fields: readonly StartField[], inputs: Record<string, unknown>): Record<string, StartValue> {
    const values: Record<string, StartValue> = {};
    for (const field of fields) {
        const value = inputs[field.key];
        if (field.type === 'boolean') values[field.key] = value === true;
        else values[field.key] = value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    }
    return values;
}

export interface StartInputsResult {
    inputs: Record<string, unknown>;
    errors: string[];
}

/** Filled values only: an empty optional field is omitted so the workflow's own default applies. */
export function buildInputs(fields: readonly StartField[], values: Record<string, StartValue>): StartInputsResult {
    const inputs: Record<string, unknown> = {};
    const errors: string[] = [];

    for (const field of fields) {
        const raw = values[field.key];
        if (field.type === 'boolean') {
            inputs[field.key] = raw === true || raw === 'true';
            continue;
        }
        const text = typeof raw === 'string' ? raw.trim() : '';
        if (!text) {
            if (field.required) errors.push(`${field.label} is required.`);
            continue;
        }
        if (field.type === 'number') {
            const value = Number(text);
            if (!Number.isFinite(value)) errors.push(`${field.label} must be a number.`);
            else inputs[field.key] = value;
            continue;
        }
        if (field.type === 'enum') {
            const allowed = field.options.length ? field.options : null;
            if (allowed && !allowed.includes(text)) errors.push(`${field.label} must be one of: ${allowed.join(', ')}.`);
            else inputs[field.key] = text;
            continue;
        }
        if (field.type === 'array' || field.type === 'object') {
            let parsed: unknown;
            try {
                parsed = JSON.parse(text);
            } catch {
                errors.push(`${field.label} must be valid JSON.`);
                continue;
            }
            if (field.type === 'array' ? !Array.isArray(parsed) : !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                errors.push(`${field.label} must be a JSON ${field.type}.`);
                continue;
            }
            inputs[field.key] = parsed;
            continue;
        }
        inputs[field.key] = text;
    }

    return { inputs, errors };
}
