/**
 * The typed required-input schema an administrator keeps for one MCP server. It lives in the versioned
 * documents API as kind `mcp-schema`, scope `global`, key = server name. An input is a header the server
 * expects (`Authorization`, `X-Tenant`, …): the project tab renders one field per input instead of asking
 * people to remember the raw `Name: value` lines.
 */

export interface McpInputField {
    /** Header name sent to the server. */
    key: string;
    /** What a person reads in the project tab. */
    label: string;
    /** Required inputs are checked before a project is saved. */
    required: boolean;
    /** Secret values are password fields and are never echoed back by the catalog. */
    secret: boolean;
    placeholder: string;
}

export interface McpInputSchema {
    inputs: McpInputField[];
}

export const MCP_SCHEMA_KIND = 'mcp-schema';
export const MCP_SCHEMA_SCOPE = 'global';
export const MCP_SCHEMA_MAX_INPUTS = 24;

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const SECRET_NAME = /(authorization|token|secret|api[-_]?key|password|passwd|cookie|credential|private[-_]?key)/i;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function isHeaderName(value: string): boolean {
    return HEADER_NAME.test(value.trim());
}

/** Header names that usually carry a credential; used to warn without showing a value. */
export function looksSecret(name: string): boolean {
    return SECRET_NAME.test(name);
}

/** Reads a document's `data` without trusting it: unknown shapes are dropped, so are duplicate names. */
export function parseInputSchema(data: unknown): McpInputSchema {
    const raw = (data as { inputs?: unknown } | null | undefined)?.inputs;
    if (!Array.isArray(raw)) return { inputs: [] };
    const seen = new Set<string>();
    const inputs: McpInputField[] = [];
    for (const entry of raw.slice(0, MCP_SCHEMA_MAX_INPUTS)) {
        if (!entry || typeof entry !== 'object') continue;
        const record = entry as Record<string, unknown>;
        const key = text(record.key, 80);
        if (!HEADER_NAME.test(key) || seen.has(key.toLowerCase())) continue;
        seen.add(key.toLowerCase());
        inputs.push({
            key,
            label: text(record.label, 80) || key,
            required: record.required !== false,
            // Stored documents written before the flag existed fall back to the name.
            secret: typeof record.secret === 'boolean' ? record.secret : SECRET_NAME.test(key),
            placeholder: text(record.placeholder, 200),
        });
    }
    return { inputs };
}

/** The `data` sent to `orpc.documents.put`, trimmed and bounded. */
export function schemaDocumentData(schema: McpInputSchema): Record<string, unknown> {
    return {
        inputs: schema.inputs.slice(0, MCP_SCHEMA_MAX_INPUTS).map((input) => {
            const key = input.key.trim();
            return {
                key,
                label: input.label.trim() || key,
                required: input.required,
                secret: input.secret,
                placeholder: input.placeholder.trim(),
            };
        }),
    };
}

export interface SchemaProblem {
    /** Index in `schema.inputs`; -1 when the problem is the list itself. */
    index: number;
    message: string;
}

/** Why the schema cannot be saved yet; an empty list means it can. */
export function schemaProblems(schema: McpInputSchema): SchemaProblem[] {
    const problems: SchemaProblem[] = [];
    if (schema.inputs.length > MCP_SCHEMA_MAX_INPUTS) {
        problems.push({ index: -1, message: `Keep at most ${MCP_SCHEMA_MAX_INPUTS} inputs.` });
    }
    const seen = new Set<string>();
    schema.inputs.forEach((input, index) => {
        const key = input.key.trim();
        if (!key) problems.push({ index, message: 'Name the header, for example Authorization.' });
        else if (!HEADER_NAME.test(key)) problems.push({ index, message: `“${key}” is not a valid header name.` });
        else if (seen.has(key.toLowerCase())) problems.push({ index, message: `“${key}” is already listed.` });
        if (key) seen.add(key.toLowerCase());
        if (/[\r\n]/.test(input.placeholder)) problems.push({ index, message: 'The placeholder must stay on one line.' });
    });
    return problems;
}

/** The current value of one input; HTTP header names are case-insensitive, so the lookup is too. */
export function readHeader(headers: Record<string, string> | undefined, key: string): string {
    const name = key.toLowerCase();
    for (const [existing, value] of Object.entries(headers ?? {})) {
        if (existing.toLowerCase() === name) return value;
    }
    return '';
}

/** Sets or clears one header without keeping a second spelling of the same name. */
export function writeHeader(headers: Record<string, string> | undefined, key: string, value: string): Record<string, string> {
    const name = key.toLowerCase();
    const next: Record<string, string> = {};
    for (const [existing, current] of Object.entries(headers ?? {})) {
        if (existing.toLowerCase() !== name) next[existing] = current;
    }
    const clean = value.replace(/[\r\n]+/g, ' ').slice(0, 2000);
    if (clean) next[key] = clean;
    return next;
}

/** Required inputs the current headers leave empty; the project tab shows these before saving. */
export function missingRequired(schema: McpInputSchema, headers: Record<string, string> | undefined): McpInputField[] {
    return schema.inputs.filter((input) => input.required && !readHeader(headers, input.key).trim());
}

export function inputCount(schema: McpInputSchema | undefined | null): number {
    return schema?.inputs.length ?? 0;
}
