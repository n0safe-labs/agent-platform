// Command output diff: running the same command twice in one job rarely means the same thing. The second output is
// compared with the first by normalized line, and the loop injects one short note (new lines, removed lines, new error
// lines) so the model notices what changed without reading the whole output again.
export const DEFAULT_HISTORY_LIMIT = 12;
const MAX_NOTE_LINES = 3;
const ERROR_LINE = /(\berror\b|\bfail(?:ed|ure|s|ing)?\b|exception|panic|traceback|fatal)/i;

export const normalizeOutputLines = (output) =>
    String(output ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/\s+$/, ''))
        .filter((line) => line.trim());

const counts = (lines) => {
    const map = new Map();
    for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
};

/**
 * `{ changed, first, added, removed, errors, summary }`. With no previous run this is the first output: nothing changed,
 * so nothing is injected. Counts are multi-set aware: a line printed twice counts twice.
 */
export function compareOutputs(previous, current, { maxLines = 20 } = {}) {
    if (previous === null || previous === undefined) return { changed: false, first: true, added: [], removed: [], errors: [], summary: '' };
    const before = counts(normalizeOutputLines(previous));
    const after = counts(normalizeOutputLines(current));
    const added = [];
    const removed = [];
    for (const [line, count] of after) {
        const extra = count - (before.get(line) ?? 0);
        for (let index = 0; index < extra && added.length < maxLines; index++) added.push(line);
    }
    for (const [line, count] of before) {
        const gone = count - (after.get(line) ?? 0);
        for (let index = 0; index < gone && removed.length < maxLines; index++) removed.push(line);
    }
    const errors = added.filter((line) => ERROR_LINE.test(line)).slice(0, MAX_NOTE_LINES);
    const changed = added.length > 0 || removed.length > 0;
    const summary = changed
        ? `+${added.length} line${added.length === 1 ? '' : 's'}, -${removed.length} line${removed.length === 1 ? '' : 's'}${errors.length ? `, ${errors.length} new error line${errors.length === 1 ? '' : 's'}` : ''}`
        : 'identical to the previous run';
    return { changed, first: false, added, removed, errors, summary };
}

/** The one short note injected above the output. Error lines are named (trimmed) so the model sees what broke. */
export function diffNote(diff, { command = '' } = {}) {
    const target = command ? `\`${String(command).replace(/\s+/g, ' ').slice(0, 120)}\`` : 'this command';
    const lines = [`[platform note] output diff vs the previous ${target} in this run: ${diff.summary}.`];
    for (const error of diff.errors.slice(0, MAX_NOTE_LINES)) lines.push(`  new error: ${error.slice(0, 160)}`);
    return lines.join('\n');
}

/** The run's per-command history: the last output, compared on the next call with the same command string. */
export class CommandOutputHistory {
    constructor({ limit = DEFAULT_HISTORY_LIMIT, clock = Date.now } = {}) {
        this.limit = limit;
        this.clock = clock;
        this.commands = new Map();
        this.diffs = [];
    }

    /** Compares with the previous run of the same command and records this output as the new baseline. */
    compare(command, output) {
        const key = String(command ?? '').replace(/\s+/g, ' ').trim();
        const previous = this.commands.get(key);
        const diff = compareOutputs(previous?.output, output);
        this.commands.delete(key);
        this.commands.set(key, { output: String(output ?? ''), at: this.clock(), runs: (previous?.runs ?? 0) + 1 });
        if (this.commands.size > this.limit) this.commands.delete(this.commands.keys().next().value);
        if (diff.changed) {
            this.diffs.push({ command: key.slice(0, 200), summary: diff.summary, errors: diff.errors.length, at: this.clock() });
            if (this.diffs.length > 20) this.diffs.shift();
        }
        return diff;
    }

    any() {
        return this.diffs.length > 0;
    }

    snapshot() {
        return { diffs: [...this.diffs], commands: [...this.commands.entries()].map(([command, entry]) => ({ command, runs: entry.runs })) };
    }

    card() {
        if (!this.diffs.length) return null;
        return {
            key: 'command-output-diff',
            title: 'Command output changes',
            tone: this.diffs.some((diff) => diff.errors) ? 'warning' : 'info',
            body: `${this.diffs.length} repeat command${this.diffs.length === 1 ? '' : 's'} produced different output; each note was injected above the output.\n\n\`\`\`agent-output-diffs\n${JSON.stringify({ diffs: this.diffs })}\n\`\`\``,
            table: { columns: ['Command', 'Diff', 'New errors'], rows: this.diffs.map((diff) => [diff.command, diff.summary, String(diff.errors)]) },
        };
    }
}
