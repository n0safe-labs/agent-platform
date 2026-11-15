// Deterministic record/replay for model replies and tool outputs. One JSON cassette holds the ordered exchange of a
// run; replay returns the recorded answer and fails loudly when the live run asks for something the cassette does not
// have (a changed prompt, a new tool, a missing entry). Every value is redacted before it is written.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { redactValue } from './checkpoints.mjs';

export const CASSETTE_VERSION = 1;
const MAX_ENTRIES = 4000;
const MAX_BYTES = 16_000_000;

export class CassetteError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CassetteError';
    }
}

/** Stable JSON: object keys sorted, so a hash does not depend on insertion order. */
export function stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

export function cassetteKey(kind, payload) {
    return createHash('sha256').update(`${kind}:${stableStringify(payload)}`).digest('hex').slice(0, 32);
}

/**
 * mode 'record' appends every exchange and writes it as it goes; 'replay' requires each recorded entry in order.
 * `now` is injectable so deterministic runs can keep a frozen clock in the file.
 */
export class Cassette {
    constructor({ file, mode = 'record', entries = [], secrets = [], now = Date.now }) {
        this.file = file;
        this.mode = mode;
        this.entries = entries;
        this.cursor = 0;
        this.secrets = secrets.filter(Boolean);
        this.now = now;
    }

    static async open(file, { mode = 'record', secrets = [], now = Date.now } = {}) {
        let entries = [];
        if (mode === 'replay') {
            let parsed;
            try {
                parsed = JSON.parse(await readFile(file, 'utf8'));
            } catch (error) {
                throw new CassetteError(`cannot replay ${file}: ${error?.code === 'ENOENT' ? 'the cassette does not exist; record it first with AGENT_CASSETTE_MODE=record' : String(error?.message ?? error)}`);
            }
            if (parsed?.version !== CASSETTE_VERSION || !Array.isArray(parsed.entries)) throw new CassetteError(`cannot replay ${file}: not a cassette (version ${parsed?.version ?? '?'})`);
            entries = parsed.entries;
        }
        return new Cassette({ file, mode, entries, secrets, now });
    }

    _take(kind, key, label) {
        if (this.cursor >= this.entries.length) throw new CassetteError(`cassette replay ended at entry ${this.cursor} without an entry for ${label}; the run did more than the recording`);
        const entry = this.entries[this.cursor];
        if (entry?.kind !== kind || entry?.key !== key) {
            throw new CassetteError(`cassette replay diverged at entry ${this.cursor}: expected ${entry?.kind}/${String(entry?.key).slice(0, 12)} for ${entry?.label ?? 'a recorded call'}, got ${kind}/${key.slice(0, 12)} for ${label}. The prompt, system prompt or tool arguments changed since recording`);
        }
        this.cursor += 1;
        return entry.value;
    }

    /** The recorded model reply, or null while recording. Throws when replay has no matching entry. */
    replayModel(body) {
        return this.mode === 'replay' ? this._take('model', cassetteKey('model', { model: body?.model, messages: body?.messages, tools: body?.tools?.map((tool) => tool.function?.name) }), `the model call (${body?.model ?? 'unknown model'})`) : null;
    }

    /** The recorded tool result, or null while recording. */
    replayTool(name, rawArguments) {
        return this.mode === 'replay' ? this._take('tool', cassetteKey('tool', { name, arguments: parse(rawArguments) }), `tool ${name}`) : null;
    }

    async _append(kind, key, label, value) {
        if (this.mode !== 'record') return;
        if (this.entries.length >= MAX_ENTRIES) throw new CassetteError(`cassette has more than ${MAX_ENTRIES} entries; start a new AGENT_CASSETTE file`);
        const entry = { kind, key, label, at: new Date(this.now()).toISOString(), value: redactValue(value, this.secrets) };
        const next = [...this.entries, entry];
        if (Buffer.byteLength(JSON.stringify({ version: CASSETTE_VERSION, entries: next }), 'utf8') > MAX_BYTES) {
            throw new CassetteError(`cassette would exceed ${MAX_BYTES} bytes; start a new AGENT_CASSETTE file`);
        }
        this.entries = next;
        await this.flush();
    }

    async recordModel(body, response) {
        return this._append('model', cassetteKey('model', { model: body?.model, messages: body?.messages, tools: body?.tools?.map((tool) => tool.function?.name) }), `model ${body?.model ?? ''}`.trim(), response);
    }

    async recordTool(name, rawArguments, outcome) {
        return this._append('tool', cassetteKey('tool', { name, arguments: parse(rawArguments) }), `tool ${name}`, { ok: Boolean(outcome?.ok), output: String(outcome?.output ?? '') });
    }

    async flush() {
        if (this.mode !== 'record' || !this.file) return;
        const serialized = JSON.stringify({ version: CASSETTE_VERSION, entries: this.entries });
        await mkdir(dirname(this.file), { recursive: true });
        const temporary = `${this.file}.${process.pid}.tmp`;
        await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600 });
        await rename(temporary, this.file);
    }
}

function parse(raw) {
    if (typeof raw !== 'string') return raw ?? {};
    try {
        return raw.trim() ? JSON.parse(raw) : {};
    } catch {
        return raw;
    }
}
