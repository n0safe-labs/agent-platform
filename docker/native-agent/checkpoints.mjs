// Durable step checkpoints: after every model call and tool batch the loop writes a small, redacted snapshot so a
// killed worker can resume instead of restarting. No model key, token or password ever reaches the file.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const CHECKPOINT_VERSION = 1;
const DEFAULT_MAX_BYTES = 512_000;
const MAX_MESSAGES = 80;
const MAX_MESSAGE_CHARS = 6000;
const MAX_DECISIONS = 20;
const SECRET_KEY = /(api[_-]?key|authorization|bearer|token|secret|password|passwd|credential|cookie)/i;

/** Replace exact secret values (the model key) in any string, plus the usual key shapes as a safety net. */
export function redactText(value, secrets = []) {
    let out = String(value ?? '');
    for (const secret of secrets) if (typeof secret === 'string' && secret) out = out.split(secret).join('[redacted]');
    out = out.replace(/\b(?:sk|pk|rk|ghp|gho|ghs|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted]');
    out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, 'Bearer [redacted]');
    return out.replace(/((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)([^\s"',]{6,})/gi, '$1[redacted]');
}

/** Recursively redact secret-looking keys and exact secret values. Bounded in depth and breadth. */
export function redactValue(value, secrets = [], depth = 0) {
    if (depth > 20) return '[truncated]';
    if (typeof value === 'string') return redactText(value, secrets);
    if (Array.isArray(value)) return value.slice(0, 200).map((entry) => redactValue(entry, secrets, depth + 1));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, entry] of Object.entries(value).slice(0, 200)) {
        out[key] = SECRET_KEY.test(key) && typeof entry === 'string' && entry ? '[redacted]' : redactValue(entry, secrets, depth + 1);
    }
    return out;
}

const clip = (value, limit) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

/**
 * A compact checkpoint. Messages are kept so the loop can continue, but bounded: the oldest are dropped first when the
 * snapshot would be too large. `summary` is what a human reads; `messages` is what the loop resumes from.
 */
export function buildCheckpoint({ step, messages, used = {}, changed = [], decisions = [], budgets = {}, phase = null, model = '', task = '', maxBytes = DEFAULT_MAX_BYTES }) {
    const kept = messages.slice(-MAX_MESSAGES).map((message) => {
        const copy = { role: message.role };
        if (typeof message.content === 'string') copy.content = clip(message.content, MAX_MESSAGE_CHARS);
        else if (message.content !== undefined) copy.content = clip(message.content, MAX_MESSAGE_CHARS);
        if (message.tool_call_id) copy.tool_call_id = String(message.tool_call_id);
        if (Array.isArray(message.tool_calls)) {
            copy.tool_calls = message.tool_calls.slice(0, 40).map((call) => ({
                id: String(call?.id ?? ''),
                type: 'function',
                function: { name: String(call?.function?.name ?? ''), arguments: clip(call?.function?.arguments ?? '', 4000) },
            }));
        }
        if (message.cache_control) copy.cache_control = message.cache_control;
        return copy;
    });
    const toolResults = kept.filter((message) => message.role === 'tool').map((message) => ({
        id: message.tool_call_id,
        chars: typeof message.content === 'string' ? message.content.length : 0,
        preview: clip(message.content, 240),
    }));
    const checkpoint = {
        version: CHECKPOINT_VERSION,
        step,
        model,
        task: clip(task || kept[1]?.content || '', 2000),
        messages: kept,
        toolResults,
        used: { prompt: Number(used.prompt) || 0, completion: Number(used.completion) || 0, total: Number(used.total) || 0, requests: Number(used.requests) || 0 },
        budgets,
        phase,
        decisions: decisions.slice(-MAX_DECISIONS).map((entry) => clip(entry, 600)),
        changed: [...new Set(changed.map(String))].slice(0, 200),
    };
    // Drop the oldest resumable turns until the serialized snapshot fits. A tool call keeps its results: resume never
    // starts with an orphaned tool message the provider would refuse.
    while (checkpoint.messages.length > 2 && Buffer.byteLength(JSON.stringify(checkpoint), 'utf8') > maxBytes) {
        const victim = checkpoint.messages[2];
        let count = 1;
        if (Array.isArray(victim?.tool_calls) || victim?.role === 'tool') {
            while (checkpoint.messages[2 + count]?.role === 'tool') count += 1;
        }
        checkpoint.messages.splice(2, count);
    }
    return checkpoint;
}

/** { valid, reason? }. A corrupt or foreign snapshot is refused, never half-used. */
export function validateCheckpoint(value) {
    if (!value || typeof value !== 'object') return { valid: false, reason: 'not an object' };
    if (value.version !== CHECKPOINT_VERSION) return { valid: false, reason: `unsupported version ${value.version}` };
    if (!Number.isInteger(value.step) || value.step < 1) return { valid: false, reason: 'step must be a positive integer' };
    if (!Array.isArray(value.messages) || value.messages.length < 2) return { valid: false, reason: 'messages are missing' };
    if (value.messages[0]?.role !== 'system' || value.messages[1]?.role !== 'user') return { valid: false, reason: 'the system prompt and task are missing' };
    if (value.used !== undefined && (typeof value.used !== 'object' || value.used === null)) return { valid: false, reason: 'used is not an object' };
    return { valid: true };
}

/** What a person reads in the checkpoint list: the last thing the agent said, or where the run was. */
export function checkpointSummary(checkpoint) {
    const messages = Array.isArray(checkpoint?.messages) ? checkpoint.messages : [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.role === 'assistant' && typeof message.content === 'string' && message.content.trim()) return clip(message.content.trim(), 2000);
    }
    return clip(checkpoint?.phase ?? '', 2000);
}

/**
 * The compact form the controller stores: where the run got to, what it had changed, and the conversation a resume
 * continues from. Already redacted by the store; the controller re-checks and bounds it again.
 */
export function checkpointReport(checkpoint) {
    return {
        version: CHECKPOINT_VERSION,
        step: checkpoint.step,
        summary: checkpointSummary(checkpoint),
        changed: Array.isArray(checkpoint.changed) ? checkpoint.changed.slice(0, 200) : [],
        messages: Array.isArray(checkpoint.messages) ? checkpoint.messages : [],
        used: checkpoint.used ?? {},
    };
}

/**
 * The state to continue from: a dangling assistant tool-call message (checkpointed right after a model call, before its
 * tools ran) is dropped so that step is asked again; a complete batch resumes at the next step.
 */
export function prepareResume(checkpoint) {
    const { valid } = validateCheckpoint(checkpoint);
    if (!valid) return null;
    const messages = checkpoint.messages.map((message) => ({ ...message }));
    const last = messages.at(-1);
    const dangling = last?.role === 'assistant' && Array.isArray(last.tool_calls);
    if (dangling) messages.pop();
    return {
        step: checkpoint.step,
        restart: dangling,
        messages,
        used: { prompt: 0, completion: 0, total: 0, requests: 0, ...(checkpoint.used ?? {}) },
        changed: Array.isArray(checkpoint.changed) ? checkpoint.changed : [],
        decisions: Array.isArray(checkpoint.decisions) ? checkpoint.decisions : [],
    };
}

/** Writes `latest.json` atomically; `load` refuses anything that does not validate. */
export class CheckpointStore {
    constructor(directory, { secrets = [], maxBytes = DEFAULT_MAX_BYTES, now = Date.now, file = 'latest.json' } = {}) {
        this.directory = directory;
        this.file = path.join(directory, file);
        this.secrets = secrets.filter(Boolean);
        this.maxBytes = maxBytes;
        this.now = now;
    }

    async save(checkpoint) {
        const clean = redactValue({ ...checkpoint, version: CHECKPOINT_VERSION, savedAt: new Date(this.now()).toISOString() }, this.secrets);
        const serialized = JSON.stringify(clean);
        if (Buffer.byteLength(serialized, 'utf8') > this.maxBytes) throw new Error(`checkpoint is larger than ${this.maxBytes} bytes`);
        await mkdir(this.directory, { recursive: true });
        const temporary = `${this.file}.${process.pid}.tmp`;
        await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600 });
        await rename(temporary, this.file);
        return this.file;
    }

    async load() {
        let parsed;
        try {
            parsed = JSON.parse(await readFile(this.file, 'utf8'));
        } catch {
            return null;
        }
        const result = validateCheckpoint(parsed);
        return result.valid ? parsed : null;
    }
}
