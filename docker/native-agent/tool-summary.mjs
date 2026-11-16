// Large tool output is summarised before it reaches the context: counts, the first and last lines, and the lines that
// look like errors. The raw text is kept in the workspace artifact folder, so the model can still read the whole thing
// with read_file when the summary is not enough. Pure shaping plus one best-effort write.
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const DEFAULT_TOOL_OUTPUT_BUDGET_CHARS = 12_000;
const MIN_BUDGET = 2_000;
const MAX_BUDGET = 20_000;
const MAX_SPILL_BYTES = 4_000_000;
const ARTIFACTS_DIR = '.agent-artifacts/tool-outputs';
const ERROR_LINE = /\b(?:error|errors|failed|failure|exception|traceback|fatal|panic|assert(?:ion)? ?error|✗|FAIL)\b/i;

/** AGENT_TOOL_OUTPUT_BUDGET_CHARS: chars of one tool result kept inline before it is summarised. */
export function readToolOutputBudget(env = process.env) {
    const value = Number.parseInt(env.AGENT_TOOL_OUTPUT_BUDGET_CHARS ?? '', 10);
    return Number.isFinite(value) ? Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, value)) : DEFAULT_TOOL_OUTPUT_BUDGET_CHARS;
}

const clip = (line, max = 220) => (line.length > max ? `${line.slice(0, max - 1)}…` : line);

/**
 * The structured digest of one oversized output: `{ summary, stats }`. `summary` is what the model gets; `stats` is what
 * the runtime card and the telemetry record. Counts, first lines, last lines and error lines only: no guessing.
 */
export function summarizeToolOutput(text, { tool = 'tool', budgetChars = DEFAULT_TOOL_OUTPUT_BUDGET_CHARS, first = 12, last = 24, maxErrors = 10 } = {}) {
    const value = String(text ?? '');
    const lines = value.split('\n');
    const errors = [];
    for (const [index, line] of lines.entries()) {
        if (errors.length >= maxErrors) break;
        if (!ERROR_LINE.test(line)) continue;
        errors.push(`${index + 1}: ${clip(line.trim())}`);
    }
    const head = lines.slice(0, Math.max(0, first));
    const tail = lines.slice(Math.max(first, lines.length - Math.max(0, last)));
    const stats = { tool, chars: value.length, lines: lines.length, errors: errors.length, budgetChars };
    const summary = [
        `[summarised output of ${tool}: ${value.length} chars, ${lines.length} lines; inline budget ${budgetChars} chars. The full output is saved as a file (path below) — read it with read_file when a line here is not enough.]`,
        `first ${head.length} line${head.length === 1 ? '' : 's'}:`,
        ...head.map((line) => `  ${clip(line)}`),
        ...(tail.length ? [`last ${tail.length} line${tail.length === 1 ? '' : 's'}:`, ...tail.map((line) => `  ${clip(line)}`)] : []),
        ...(errors.length ? [`lines that look like errors (${errors.length}):`, ...errors.map((line) => `  ${line}`)] : ['no line looked like an error.']),
    ].join('\n');
    return { summary, stats };
}

/** The stable relative path of a spilled output: the same text in the same tool run maps to the same file. */
export function spillPath(text, { tool = 'tool', now = Date.now() } = {}) {
    const hash = createHash('sha1').update(String(text ?? '')).digest('hex').slice(0, 12);
    const safeTool = String(tool).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'tool';
    return `${ARTIFACTS_DIR}/${now}-${safeTool}-${hash}.txt`;
}

/**
 * Writes the raw output under `.agent-artifacts/tool-outputs/` (skipped by repo scans and change lists). Best-effort:
 * returns the relative path, or null when the file could not be written or the output is too large to keep.
 */
export async function spillToolOutput(root, text, options = {}) {
    const value = String(text ?? '');
    if (!root || value.length > MAX_SPILL_BYTES) return null;
    const relative = spillPath(value, options);
    try {
        const absolute = path.join(root, relative);
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        await fs.writeFile(absolute, value);
        return relative;
    } catch {
        return null;
    }
}

/** Summarise and keep the raw output: `{ summary, stats, rawPath }`, with `rawPath` null when it could not be kept. */
export async function compactToolOutput(root, text, options = {}) {
    const compacted = summarizeToolOutput(text, options);
    const rawPath = await spillToolOutput(root, text, options);
    return { ...compacted, rawPath, summary: rawPath ? `${compacted.summary}\nfull output: ${rawPath}` : `${compacted.summary}\nthe full output was too large to keep inline or on disk; the first and last lines above are what survived.` };
}
