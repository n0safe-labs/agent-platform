// Step steering: instructions that arrive while the agent works (an AHP action, or a queue file) are injected at the
// next safe step, with their provenance, instead of being lost or silently changing the task.
import { readFile } from 'node:fs/promises';

const MAX_QUEUE = 100;
const MAX_ITEMS_PER_DRAIN = 5;
const MAX_TEXT = 4000;

/** Accepts a JSON array, JSON lines, or a `text || text` one-liner from AGENT_STEER_QUEUE. */
export function parseSteering(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter((entry) => typeof entry === 'string' || typeof entry?.text === 'string');
        if (typeof parsed === 'string') return [parsed];
    } catch { /* not JSON: fall through to lines */ }
    return raw.split(/\r?\n|\|\|/).map((line) => line.trim()).filter(Boolean);
}

export class SteeringQueue {
    constructor({ items = [], file = null, now = Date.now, max = MAX_QUEUE } = {}) {
        this.items = [];
        this.file = file;
        this.now = now;
        this.max = max;
        this.seen = 0;
        for (const item of items) this.push(item, { source: 'queue' });
    }

    /** Returns false when the queue is full (bounded memory; the caller can say so). */
    push(text, { source = 'ahp' } = {}) {
        const value = String(text ?? '').trim().slice(0, MAX_TEXT);
        if (!value || this.items.length >= this.max) return false;
        this.items.push({ text: value, source: String(source).slice(0, 60), at: new Date(this.now()).toISOString() });
        return true;
    }

    /** New instructions from the file (if any) plus anything pushed, at most 5, oldest first. */
    async drain() {
        if (this.file) {
            try {
                const parsed = parseSteering(await readFile(this.file, 'utf8'));
                if (parsed.length > this.seen) {
                    for (const item of parsed.slice(this.seen)) this.push(typeof item === 'string' ? item : item.text, { source: 'file' });
                    this.seen = parsed.length;
                }
            } catch { /* a missing or half-written queue file is simply empty */ }
        }
        return this.items.splice(0, MAX_ITEMS_PER_DRAIN);
    }
}

/** The message the model sees. The source and step stay in the text: the instruction is never anonymous. */
export function steeringNote(item, step) {
    return `[platform note: steering from ${item?.source ?? 'queue'} at step ${step}] ${String(item?.text ?? '').trim()}`;
}
