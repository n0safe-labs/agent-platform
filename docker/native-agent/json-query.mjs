// Minimal JSON path lookup for `json_query`: `$.a.b[0]["c"]`, `.items[1].name`, `items.1.name` (1 is a key there).
// Pure functions: the caller reads the file, caps its size and shapes the output.

export class JsonQueryError extends Error {}

/** Path segments (strings and array indexes) of a dot/bracket path. `$` or an empty path is the whole document. */
export function parseJsonPath(input) {
    if (typeof input !== 'string') throw new JsonQueryError('json_path must be a string such as $.items[0].name');
    let text = input.trim();
    if (text === '' || text === '$') return [];
    if (text.startsWith('$')) text = text.slice(1);
    const segments = [];
    let index = 0;
    while (index < text.length) {
        const char = text[index];
        if (char === '.') {
            index += 1;
            const match = /^[^.[\]]+/.exec(text.slice(index));
            if (!match) throw new JsonQueryError(`json_path has an empty key after "." at ${index}`);
            segments.push(match[0]);
            index += match[0].length;
            continue;
        }
        if (char === '[') {
            const close = text.indexOf(']', index);
            if (close < 0) throw new JsonQueryError('json_path has an unclosed "["');
            const inner = text.slice(index + 1, close).trim();
            if (/^\d+$/.test(inner)) segments.push(Number(inner));
            else if (/^(['"]).*\1$/.test(inner)) segments.push(inner.slice(1, -1));
            else throw new JsonQueryError(`json_path has an invalid index [${inner.slice(0, 40)}]: use [0] or ["key"]`);
            index = close + 1;
            continue;
        }
        const match = /^[^.[\]]+/.exec(text.slice(index));
        if (!match) throw new JsonQueryError(`json_path has an unexpected "${char}" at ${index}`);
        segments.push(match[0]);
        index += match[0].length;
    }
    return segments;
}

const label = (segments) => (segments.length ? `$${segments.map((segment) => (typeof segment === 'number' ? `[${segment}]` : `.${segment}`)).join('')}` : '$');

/** The value at `segments`; throws JsonQueryError naming the missing key/index and the keys that do exist. */
export function queryJson(document, segments) {
    let value = document;
    const walked = [];
    for (const segment of segments) {
        if (typeof segment === 'number') {
            if (!Array.isArray(value)) throw new JsonQueryError(`${label(walked)} is not an array, so [${segment}] cannot be read`);
            if (segment >= value.length) throw new JsonQueryError(`${label(walked)} has ${value.length} item(s); index ${segment} is out of range`);
            value = value[segment];
        } else {
            if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new JsonQueryError(`${label(walked)} is not an object, so .${segment} cannot be read`);
            if (!Object.hasOwn(value, segment)) {
                const keys = Object.keys(value);
                throw new JsonQueryError(`${label(walked)} has no key "${segment}"; keys: ${keys.slice(0, 12).join(', ') || '(none)'}${keys.length > 12 ? `, … ${keys.length - 12} more` : ''}`);
            }
            value = value[segment];
        }
        walked.push(segment);
    }
    return value;
}

/** JSON text of the value, cut at `maxChars` with an explicit marker. */
export function formatJsonValue(value, maxChars = 4000) {
    const text = JSON.stringify(value, null, 2) ?? 'null';
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars)}\n[… ${text.length - maxChars} more characters; raise max_chars (max 20000) or query a deeper path …]`;
}
