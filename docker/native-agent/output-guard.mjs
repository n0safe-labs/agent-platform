// Final-answer guard for harness output contracts: validate once, ask for exactly one repair turn, then report
// what is still wrong instead of silently accepting or looping.
const REPAIR_MARK = '[platform note] Your final answer does not satisfy';

function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateSchema(value, schema, path, problems) {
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

function parseObject(text) {
    const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const start = trimmed.search(/[[{]/);
    if (start === -1) return undefined;
    try {
        return JSON.parse(trimmed.slice(start));
    } catch {
        return undefined;
    }
}

export function validateOutput(text, contract) {
    if (!contract) return { ok: true, problems: [] };
    const body = String(text ?? '').trim();
    if (!body) return { ok: false, problems: ['the output is empty'] };
    if (contract.format === 'text' || contract.format === 'markdown') return { ok: true, problems: [] };
    if (contract.format === 'patch') {
        const problems = /^(diff --git|---\s|\+\+\+\s)/m.test(body) ? [] : ['the output must be a unified diff (---/+++ or diff --git)'];
        return { ok: problems.length === 0, problems };
    }
    const value = parseObject(body);
    if (value === undefined) return { ok: false, problems: ['the output must be valid JSON'] };
    const problems = [];
    if (isObject(value)) {
        for (const field of contract.fields) if (!(field in value)) problems.push(`missing field "${field}"`);
    } else if (contract.fields.length > 0) {
        problems.push(`the output must be an object with fields: ${contract.fields.join(', ')}`);
    }
    if (contract.schema?.trim()) {
        try {
            validateSchema(value, JSON.parse(contract.schema), '$', problems);
        } catch {
            // A free-form schema description is advisory; it cannot fail an otherwise valid output.
        }
    }
    return { ok: problems.length === 0, problems };
}

export function repairMessage(problems) {
    return `${REPAIR_MARK} the harness output contract.\n${problems.map((problem) => `- ${problem}`).join('\n')}\nReturn the corrected final answer now. Do not call tools unless the answer is impossible without one.`;
}

export function alreadyRepaired(messages) {
    return messages.some((message) => message?.role === 'user' && typeof message.content === 'string' && message.content.startsWith(REPAIR_MARK));
}

export function remainingProblem(problems) {
    return problems.length ? `\n\n> Output contract not satisfied: ${problems.join('; ')}` : '';
}
