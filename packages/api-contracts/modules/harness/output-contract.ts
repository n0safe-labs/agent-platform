import type { HarnessOutputContract } from './spec';

export interface HarnessOutputValidation {
    ok: boolean;
    problems: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A tiny subset of JSON Schema: `required`, `properties.<name>.type` and `enum`. Enough to catch a broken output. */
function validateSchema(value: unknown, schema: unknown, path: string, problems: string[]): void {
    if (!isObject(schema)) return;
    if (typeof schema.type === 'string') {
        const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
        if (schema.type !== actual) problems.push(`${path} must be ${schema.type}, got ${actual}`);
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) problems.push(`${path} must be one of ${schema.enum.join(', ')}`);
    if (isObject(value) && Array.isArray(schema.required)) {
        for (const name of schema.required) if (typeof name === 'string' && !(name in value)) problems.push(`${path}.${name} is required`);
    }
    if (isObject(value) && isObject(schema.properties)) {
        for (const [name, child] of Object.entries(schema.properties)) {
            if (name in value) validateSchema(value[name], child, `${path}.${name}`, problems);
        }
    }
    if (Array.isArray(value) && schema.items !== undefined) {
        value.forEach((entry, index) => validateSchema(entry, schema.items, `${path}[${index}]`, problems));
    }
}

function parseObject(text: string): unknown {
    const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const start = trimmed.search(/[[{]/);
    if (start === -1) return undefined;
    try {
        return JSON.parse(trimmed.slice(start));
    } catch {
        return undefined;
    }
}

/** Validate the agent's final text against the phase's output contract. Pure; no repair is performed here. */
export function validateHarnessOutput(text: string, contract: HarnessOutputContract): HarnessOutputValidation {
    const problems: string[] = [];
    const body = text.trim();
    if (!body) return { ok: false, problems: ['the output is empty'] };
    if (contract.format === 'text' || contract.format === 'markdown') return { ok: true, problems };

    if (contract.format === 'patch') {
        if (!/^(diff --git|---\s|\+\+\+\s)/m.test(body)) problems.push('the output must be a unified diff (---/+++ or diff --git)');
        return { ok: problems.length === 0, problems };
    }

    const value = parseObject(body);
    if (value === undefined) {
        problems.push('the output must be valid JSON');
        return { ok: false, problems };
    }
    if (isObject(value)) {
        for (const field of contract.fields) if (!(field in value)) problems.push(`missing field "${field}"`);
    } else if (contract.fields.length > 0) {
        problems.push(`the output must be an object with fields: ${contract.fields.join(', ')}`);
    }
    if (contract.schema.trim()) {
        try {
            validateSchema(value, JSON.parse(contract.schema), '$', problems);
        } catch {
            // A free-form schema description is advisory; it must not fail an otherwise valid output.
        }
    }
    return { ok: problems.length === 0, problems };
}

/** The one corrective turn the loop sends when the final answer does not satisfy the contract. */
export function renderHarnessOutputRepair(problems: readonly string[]): string {
    return [
        '[platform note] Your final answer does not satisfy the harness output contract.',
        ...problems.map((problem) => `- ${problem}`),
        'Return the corrected final answer now. Do not call tools unless the answer is impossible without one.',
    ].join('\n');
}
