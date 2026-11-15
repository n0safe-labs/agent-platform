/**
 * Stable, bounded serialization and hashing for dedupe keys. Insertion order of
 * object keys never changes the result, so equal payloads hash equal.
 */

const MAX_DEPTH = 4;
const MAX_ITEMS = 50;

export function stableSerialize(value: unknown, depth = 0): string {
    if (depth > MAX_DEPTH) return '"[deep]"';
    if (value === null) return 'null';
    if (value === undefined) return '"[undefined]"';
    if (typeof value !== 'object') return JSON.stringify(value) ?? '"[unserializable]"';
    if (Array.isArray(value)) {
        return `[${value.slice(0, MAX_ITEMS).map((item) => stableSerialize(item, depth + 1)).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .slice(0, MAX_ITEMS)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item, depth + 1)}`).join(',')}}`;
}

/** FNV-1a 32-bit, hex encoded. Deterministic and dependency free. */
export function fnv1a(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

export function stableHash(value: unknown): string {
    return fnv1a(stableSerialize(value));
}
