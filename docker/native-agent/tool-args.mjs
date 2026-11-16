// Tool-argument auto-repair: the model's arguments are checked against the tool's own JSON schema and the common
// mistakes are fixed before the call is dispatched (double-encoded JSON, a bare string for a one-field tool, numeric
// strings for integers, quoted strings, a scalar sent where a list is expected, unknown fields). Pure; the loop owns
// the retry and the reporting.
const CLIP = 80;

const clip = (value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
    const flat = String(text ?? '').replace(/\s+/g, ' ');
    return flat.length > CLIP ? `${flat.slice(0, CLIP - 1)}…` : flat;
};

/** The function definition (name + parameters) for `name` from the run's definitions. */
export function schemaFor(definitions, name) {
    for (const entry of definitions ?? []) {
        const fn = entry?.function ?? entry;
        if (fn?.name === name) return fn;
    }
    return null;
}

const FENCE = /^```(?:json)?\s*([\s\S]*?)```$/i;
const TRAILING_COMMA = /,\s*([}\]])/g;

const parseText = (text) => {
    const unfenced = text.replace(FENCE, '$1').trim();
    const candidates = [text, unfenced, text.replace(TRAILING_COMMA, '$1'), unfenced.replace(TRAILING_COMMA, '$1')];
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
        const inner = text.slice(start, end + 1);
        candidates.push(inner, inner.replace(TRAILING_COMMA, '$1'));
    }
    for (const candidate of candidates) {
        try {
            return JSON.parse(candidate);
        } catch { /* try the next shape */ }
    }
    return undefined;
};

const onlyRequiredString = (schema) => {
    const properties = schema?.parameters?.properties ?? {};
    const required = schema?.parameters?.required ?? [];
    return required.length === 1 && properties[required[0]]?.type === 'string' ? required[0] : null;
};

/** A JSON string parsed as JSON: `"{\"a\":1}"` and `"\"src/a.ts\""` are one level too deep. */
function unwrap(value, repairs) {
    let current = value;
    for (let depth = 0; depth < 2 && typeof current === 'string'; depth++) {
        const text = current.trim();
        if (!/^[[{]|^".*"$/.test(text)) break;
        try {
            current = JSON.parse(text);
            repairs.push({ field: '$', kind: 'double-encoded', to: clip(current) });
        } catch {
            break;
        }
    }
    return current;
}

const stripQuotes = (value) => {
    const text = value.trim();
    if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) return text.slice(1, -1);
    return value;
};

const numeric = (value) => (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : value);

function coerce(value, spec, field, repairs) {
    if (!spec || value === null || value === undefined) return value;
    const type = spec.type;
    if (type === 'string') {
        if (typeof value === 'number' || typeof value === 'boolean') {
            repairs.push({ field, kind: 'type', from: clip(value), to: String(value) });
            return String(value);
        }
        if (typeof value === 'string') {
            const stripped = stripQuotes(value);
            if (stripped !== value) {
                repairs.push({ field, kind: 'extra-quotes', from: clip(value), to: clip(stripped) });
                return stripped;
            }
        }
        return value;
    }
    if (type === 'integer' || type === 'number') {
        const number = numeric(value);
        if (typeof number === 'number' && Number.isFinite(number)) {
            if (typeof value === 'string') repairs.push({ field, kind: 'type', from: clip(value), to: String(number) });
            return type === 'integer' ? Math.trunc(number) : number;
        }
        return value;
    }
    if (type === 'boolean') {
        if (typeof value === 'string' && /^(true|false)$/i.test(value.trim())) {
            const flag = value.trim().toLowerCase() === 'true';
            repairs.push({ field, kind: 'type', from: clip(value), to: String(flag) });
            return flag;
        }
        if (value === 1 || value === 0) {
            repairs.push({ field, kind: 'type', from: clip(value), to: value === 1 ? 'true' : 'false' });
            return value === 1;
        }
        return value;
    }
    if (type === 'array') {
        if (typeof value === 'string' || typeof value === 'number' || (value && typeof value === 'object' && !Array.isArray(value))) {
            let list = value;
            if (typeof value === 'string') {
                try {
                    list = JSON.parse(value);
                } catch {
                    list = [stripQuotes(value)];
                }
            }
            if (!Array.isArray(list)) list = [list];
            repairs.push({ field, kind: 'type', from: clip(value), to: clip(list) });
            return list.map((entry, index) => coerce(entry, spec.items, `${field}[${index}]`, repairs));
        }
        return value;
    }
    if (type === 'object' && typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === 'object') {
                repairs.push({ field, kind: 'type', from: clip(value), to: clip(parsed) });
                return parsed;
            }
        } catch { /* leave it to the tool's own validation */ }
    }
    return value;
}

/**
 * `{ args, repairs }` when the arguments can be made to fit the schema, `{ error }` when they cannot. `repairs` is a
 * bounded list of `{field, kind, from?, to?}` for the notice and the runtime card.
 */
export function repairToolArguments(definitions, name, raw, { maxRepairs = 10 } = {}) {
    const schema = schemaFor(definitions, name);
    const repairs = [];
    let value = raw;
    if (typeof value === 'string') {
        if (!value.trim()) value = {};
        else {
            value = parseText(value);
            if (value === undefined) {
                const field = onlyRequiredString(schema);
                if (!field) return { error: `${name}: the arguments are not valid JSON and could not be repaired` };
                repairs.push({ field, kind: 'bare-value', from: clip(raw) });
                value = { [field]: raw.trim() };
            }
        }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        // A double-encoded payload arrives as { "<json>": "..." } only when the model wrapped a JSON string in a key; that
        // is not a repair worth guessing. Keep the object as sent.
    }
    value = unwrap(value, repairs);
    if (Array.isArray(value) || value === null || typeof value !== 'object') {
        const field = onlyRequiredString(schema);
        if (!field || typeof value === 'object') return { error: `${name}: the arguments must be a JSON object` };
        repairs.push({ field, kind: 'bare-value', from: clip(value) });
        value = { [field]: String(value) };
    }

    const properties = schema?.parameters?.properties;
    if (!properties) return { args: value, repairs: repairs.slice(0, maxRepairs) };
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
        // Unknown fields are kept: the dispatcher's handlers ignore them, and some loop-level arguments (dry-run
        // `confirm`) are not part of the tool schema. Only the schema's own fields are coerced.
        if (!properties[key]) {
            out[key] = entry;
            continue;
        }
        const coerced = coerce(entry, properties[key], key, repairs);
        if (coerced !== null || properties[key].type === 'null') out[key] = coerced;
        else repairs.push({ field: key, kind: 'dropped-null' });
    }
    const missing = (schema.parameters.required ?? []).filter((key) => out[key] === undefined);
    if (missing.length) return { error: `${name}: missing required ${missing.map((key) => `\`${key}\``).join(', ')}` };
    return { args: out, repairs: repairs.slice(0, maxRepairs) };
}

/** One line for the model and the notice: what was repaired before this call. Empty when nothing was. */
export function describeRepairs(repairs) {
    if (!repairs?.length) return '';
    return repairs.map((repair) => `${repair.field}: ${repair.kind}${repair.from !== undefined ? ` (${repair.from} → ${repair.to ?? '…'})` : ''}`).join('; ');
}
