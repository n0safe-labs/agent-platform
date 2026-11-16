import { z } from 'zod';
import type { HarnessOutputContract, HarnessOutputFormat } from './spec';

/** The field types the visual contract builder can emit; a deliberate subset of JSON Schema. */
export const HARNESS_CONTRACT_FIELD_TYPES = ['string', 'number', 'integer', 'boolean', 'array', 'object'] as const;
export type HarnessContractFieldType = (typeof HARNESS_CONTRACT_FIELD_TYPES)[number];

export const harnessContractFieldSchema = z.object({
    name: z.string().trim().min(1).max(64),
    type: z.enum(HARNESS_CONTRACT_FIELD_TYPES).default('string'),
    required: z.boolean().default(false),
    description: z.string().trim().max(300).default(''),
    /** When non-empty the field becomes a JSON Schema enum and must be one of these strings. */
    options: z.array(z.string().trim().min(1).max(200)).default([]),
    /** Element type for `array` fields. */
    itemType: z.enum(['string', 'number', 'integer', 'boolean']).default('string'),
});
export type HarnessContractField = z.infer<typeof harnessContractFieldSchema>;
export type HarnessContractFieldInput = z.input<typeof harnessContractFieldSchema>;

export const harnessOutputContractBuildSchema = z.object({
    ok: z.boolean(),
    contract: z.object({
        format: z.enum(['text', 'markdown', 'json', 'patch']),
        fields: z.array(z.string()),
        schema: z.string(),
    }),
    /** Pretty-printed JSON Schema, empty for non-JSON formats. */
    schemaJson: z.string(),
    /** A payload that satisfies the generated contract; null for non-JSON formats. */
    sample: z.unknown().nullable(),
    sampleJson: z.string(),
    problems: z.array(z.string()),
    validation: z
        .object({ ok: z.boolean(), problems: z.array(z.string()) })
        .nullable(),
});
export type HarnessOutputContractBuild = z.infer<typeof harnessOutputContractBuildSchema>;

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function propertySchema(field: HarnessContractField): Record<string, unknown> {
    const base: Record<string, unknown> = field.options.length > 0 ? { type: 'string', enum: [...field.options] } : { type: field.type };
    if (field.type === 'array') {
        base.items = { type: field.itemType };
        delete base.enum;
    }
    if (field.description.trim()) base.description = field.description.trim();
    return base;
}

function sampleValue(field: HarnessContractField): unknown {
    if (field.options.length > 0) return field.options[0];
    switch (field.type) {
        case 'number':
            return 0;
        case 'integer':
            return 0;
        case 'boolean':
            return true;
        case 'array':
            return [sampleScalar(field.itemType)];
        case 'object':
            return {};
        case 'string':
        default:
            return 'sample';
    }
}

function sampleScalar(type: HarnessContractField['itemType']): unknown {
    return type === 'boolean' ? true : type === 'string' ? 'sample' : 0;
}

/**
 * Turn the visual field list into the contract the executor validates against.
 * The generated schema is a JSON Schema object; a broken field list is reported, never thrown.
 */
export function buildHarnessOutputContract(
    fields: readonly HarnessContractField[],
    format: HarnessOutputFormat = 'json',
    sampleText?: string,
): HarnessOutputContractBuild {
    const problems: string[] = [];
    const names = new Set<string>();
    const properties: Record<string, unknown> = {};
    const sample: Record<string, unknown> = {};
    const required: string[] = [];

    if (fields.length === 0) problems.push('add at least one field');
    for (const field of fields) {
        if (!IDENTIFIER.test(field.name)) problems.push(`field "${field.name}" must be a valid identifier`);
        if (names.has(field.name)) problems.push(`field "${field.name}" is declared twice`);
        names.add(field.name);
        if (field.type === 'array' && !field.itemType) problems.push(`field "${field.name}" needs an item type`);
        if (field.options.length > 0 && field.type !== 'string') {
            problems.push(`field "${field.name}" declares options but is not a string`);
        }
        properties[field.name] = propertySchema(field);
        sample[field.name] = sampleValue(field);
        if (field.required) required.push(field.name);
    }

    const schema =
        format === 'json'
            ? JSON.stringify({
                  type: 'object',
                  ...(required.length > 0 ? { required } : {}),
                  properties,
                  additionalProperties: true,
              })
            : '';
    const contract: HarnessOutputContract = {
        format,
        // The executor treats `fields` as the required outputs; optional fields live only in the schema.
        fields: required,
        schema,
    };
    const sampleJson = format === 'json' ? JSON.stringify(sample, null, 2) : '';

    let validation: HarnessOutputContractBuild['validation'] = null;
    if (sampleText !== undefined && sampleText.trim() !== '') {
        validation = validateWithContract(sampleText, contract);
    }

    return {
        ok: problems.length === 0,
        contract,
        schemaJson: schema ? JSON.stringify(JSON.parse(schema), null, 2) : '',
        sample: format === 'json' && problems.length === 0 ? sample : null,
        sampleJson,
        problems,
        validation,
    };
}

/** Local check so the builder can validate a pasted payload without importing the executor. */
function validateWithContract(text: string, contract: HarnessOutputContract): { ok: boolean; problems: string[] } {
    if (contract.format !== 'json') return { ok: true, problems: [] };
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return { ok: false, problems: ['the sample is not valid JSON'] };
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { ok: false, problems: ['the sample must be a JSON object'] };
    }
    const problems: string[] = [];
    const object = value as Record<string, unknown>;
    for (const field of contract.fields) if (!(field in object)) problems.push(`${field} is required`);
    return { ok: problems.length === 0, problems };
}
