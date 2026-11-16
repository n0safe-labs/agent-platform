/**
 * Runtime limits a native run reports as living cards: per-tool budgets, BM25 retrieval, edit snapshots, command-output
 * diffs and the model fallback switch. The controller passes the deployment's settings through (env wiring only) and
 * this module reduces the job's events to counts, so the dashboard and telemetry agree on what the guards did.
 */

export const LIMIT_KEYS = {
    budgets: 'tool-budgets',
    retrieval: 'retrieval',
    snapshots: 'edit-snapshots',
    outputDiffs: 'command-output-diff',
    fallback: 'model-fallback',
} as const;

/** The variables the native worker reads for these guards; only the ones the deployment set are forwarded. */
export const LIMIT_ENV_KEYS = [
    'AGENT_TOOL_BUDGETS',
    'AGENT_TOOL_BUDGET_WARN',
    'AGENT_RETRIEVAL_TOKENS',
    'AGENT_RETRIEVAL_TOP_K',
    'AGENT_RETRIEVAL_MAX_FILES',
    'AGENT_EDIT_SNAPSHOTS',
    'AGENT_SNAPSHOT_FILES',
    'AGENT_SNAPSHOT_FILE_BYTES',
    'AGENT_SNAPSHOT_TOTAL_BYTES',
    'AGENT_MODEL_FALLBACKS',
    'AGENT_MODEL_SWITCHES',
    'AGENT_HELP_LIMIT',
] as const;

/** `{ AGENT_TOOL_BUDGETS: '...' }`: trimmed, empties dropped, never inventing a value the deployment did not set. */
export function runtimeLimitEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of LIMIT_ENV_KEYS) {
        const value = typeof env[key] === 'string' ? env[key]!.trim() : '';
        if (value) out[key] = value;
    }
    return out;
}

export interface RuntimeLimitSummary {
    any: boolean;
    budgets: { tools: number; refused: number } | null;
    retrieval: { citations: string[]; tokens: number; dropped: number } | null;
    snapshots: { files: number; totalBytes: number } | null;
    outputDiffs: { commands: number; errors: number } | null;
    fallback: { from: string; to: string } | null;
}

const MAX_CITATIONS = 12;
const MAX_TEXT = 300;

const text = (value: unknown, max = MAX_TEXT): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

type JobEventLike = { type?: string; payload?: Record<string, unknown> | null };

const fence = (tag: string) => new RegExp('```' + tag + '\\s*\\n([\\s\\S]*?)```');

/** The fenced JSON payload of one card in the event stream, newest last. */
function payloadsOf(events: readonly JobEventLike[], key: string, tag: string): Array<Record<string, unknown>> {
    const pattern = fence(tag);
    const out: Array<Record<string, unknown>> = [];
    for (const event of events) {
        const card = event.payload?.card as Record<string, unknown> | undefined;
        if (!card || card.key !== key || typeof card.body !== 'string') continue;
        const match = pattern.exec(card.body);
        if (!match) continue;
        try {
            const parsed: unknown = JSON.parse(match[1] ?? '');
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.push(parsed as Record<string, unknown>);
        } catch {
            // A half-written card is ignored; an earlier valid one still counts.
        }
    }
    return out;
}

const last = <T,>(values: T[]): T | null => (values.length ? values[values.length - 1]! : null);

/** Counts for the job's telemetry: the latest card of each kind, reduced to what a report needs. */
export function summarizeRuntimeLimits(events: readonly JobEventLike[]): RuntimeLimitSummary {
    const budget = last(payloadsOf(events, LIMIT_KEYS.budgets, 'agent-tool-budgets'));
    const retrieval = last(payloadsOf(events, LIMIT_KEYS.retrieval, 'agent-retrieval'));
    const snapshots = last(payloadsOf(events, LIMIT_KEYS.snapshots, 'agent-edit-snapshots'));
    const diffs = last(payloadsOf(events, LIMIT_KEYS.outputDiffs, 'agent-output-diffs'));
    const fallback = last(payloadsOf(events, LIMIT_KEYS.fallback, 'agent-model-fallback'));

    const summary: RuntimeLimitSummary = {
        any: Boolean(budget || retrieval || snapshots || diffs || fallback),
        budgets: budget
            ? { tools: list(budget.tools).length, refused: count(budget.refused) }
            : null,
        retrieval: retrieval
            ? {
                  citations: list(retrieval.citations)
                      .map((entry) => text((entry as Record<string, unknown> | null)?.citation, 200))
                      .filter(Boolean)
                      .slice(0, MAX_CITATIONS),
                  tokens: count(retrieval.tokens),
                  dropped: count(retrieval.dropped),
              }
            : null,
        snapshots: snapshots ? { files: list(snapshots.files).length, totalBytes: count(snapshots.totalBytes) } : null,
        outputDiffs: diffs
            ? { commands: list(diffs.diffs).length, errors: list(diffs.diffs).reduce<number>((sum, entry) => sum + count((entry as Record<string, unknown> | null)?.errors), 0) }
            : null,
        fallback: fallback
            ? (() => {
                  const latest = last(list(fallback.switches)) as Record<string, unknown> | null;
                  return latest ? { from: text(latest.from, 200), to: text(latest.to, 200) } : null;
              })()
            : null,
    };
    return summary;
}
