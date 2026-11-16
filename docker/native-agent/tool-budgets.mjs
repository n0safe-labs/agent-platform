// Per-tool budgets: how many times a tool may run in one job, and how long it may spend in total. The loop checks the
// budget before dispatch (hard refusal at 100% of the quota), warns once per tool when 80% is consumed, and records the
// whole run in a card. Opt-in: `AGENT_TOOL_BUDGETS` is JSON, or "default" for conservative built-in limits.
import { canonicalToolName } from './tool-styles.mjs';

export const DEFAULT_WARN_AT = 0.8;
const MAX_TOOLS = 40;

/** Conservative ceilings used when the deployment asks for `AGENT_TOOL_BUDGETS=default`. */
export const DEFAULT_TOOL_BUDGETS = {
    run_command: { calls: 60, ms: 30 * 60_000 },
    read_file: { calls: 300, ms: 10 * 60_000 },
    read_many_files: { calls: 100 },
    search: { calls: 150, ms: 10 * 60_000 },
    find_files: { calls: 100 },
    write_file: { calls: 150 },
    replace_in_file: { calls: 300 },
    apply_edits: { calls: 100 },
    apply_patch: { calls: 100 },
};

const int = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

const positive = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
};

function normalize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const budgets = {};
    for (const [name, value] of Object.entries(raw).slice(0, MAX_TOOLS)) {
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) continue;
        const entry = typeof value === 'object' && value !== null ? value : { calls: value };
        const calls = positive(entry.calls);
        const ms = positive(entry.ms);
        if (calls || ms) budgets[canonicalToolName(name)] = { ...(calls ? { calls } : {}), ...(ms ? { ms } : {}) };
    }
    return budgets;
}

/** `{ enabled, budgets, warnAt }`. Unset or unparsable means the feature is off. */
export function readToolBudgets(env = process.env) {
    const raw = String(env.AGENT_TOOL_BUDGETS ?? '').trim();
    const warnValue = Number(env.AGENT_TOOL_BUDGET_WARN);
    const warnAt = Number.isFinite(warnValue) ? Math.min(0.95, Math.max(0.5, warnValue)) : DEFAULT_WARN_AT;
    if (!raw) return { enabled: false, budgets: {}, warnAt };
    let parsed = null;
    if (raw === 'default') parsed = DEFAULT_TOOL_BUDGETS;
    else if (raw.startsWith('{')) {
        try {
            parsed = JSON.parse(raw);
        } catch {
            parsed = null; // a typo must not brick the run: budgets stay off
        }
    }
    const budgets = normalize(parsed);
    return { enabled: Object.keys(budgets).length > 0, budgets, warnAt };
}

const pct = (used, limit) => (limit ? Math.min(1, used / limit) : 0);

/**
 * The run's tool-budget ledger. `before` refuses at 100% of a quota; `after` records the call and returns a one-time
 * warning when a quota crosses the warning line. `snapshot` is what the card and the job telemetry read.
 */
export class ToolBudgetTracker {
    constructor({ enabled = false, budgets = {}, warnAt = DEFAULT_WARN_AT, clock = Date.now } = {}) {
        this.enabled = Boolean(enabled && Object.keys(budgets ?? {}).length);
        this.budgets = this.enabled ? budgets : {};
        this.warnAt = warnAt;
        this.clock = clock;
        this.used = new Map();
        this.warned = new Set();
        this.refused = [];
    }

    budgetFor(name) {
        return this.budgets[canonicalToolName(name)] ?? null;
    }

    row(name) {
        const key = canonicalToolName(name);
        if (!this.used.has(key)) this.used.set(key, { calls: 0, ms: 0 });
        return this.used.get(key);
    }

    /** `{ allowed }` or a refusal naming the exhausted quota. Reserves the call so parallel batches cannot overshoot. */
    before(name) {
        const budget = this.budgetFor(name);
        if (!budget) return { allowed: true };
        const row = this.row(name);
        if (budget.calls && row.calls >= budget.calls) return { allowed: false, tool: canonicalToolName(name), kind: 'calls', limit: budget.calls, used: row.calls };
        if (budget.ms && row.ms >= budget.ms) return { allowed: false, tool: canonicalToolName(name), kind: 'time', limit: budget.ms, used: row.ms };
        row.calls += 1;
        return { allowed: true };
    }

    /** Records how long the call took. Returns `{ warning }` the first time a quota crosses `warnAt`. */
    after(name, ms = 0) {
        const budget = this.budgetFor(name);
        if (!budget) return {};
        const key = canonicalToolName(name);
        const row = this.row(name);
        row.ms += Math.max(0, Math.round(Number(ms) || 0));
        if (this.warned.has(key)) return {};
        const ratio = Math.max(pct(row.calls, budget.calls), pct(row.ms, budget.ms));
        if (ratio < this.warnAt) return {};
        this.warned.add(key);
        return { warning: { tool: key, used: budget.calls ? row.calls : row.ms, limit: budget.calls ?? budget.ms, kind: budget.calls && pct(row.calls, budget.calls) >= pct(row.ms, budget.ms) ? 'calls' : 'time', pct: ratio } };
    }

    refuse(verdict) {
        this.refused.push({ tool: verdict.tool, kind: verdict.kind, limit: verdict.limit, at: this.clock() });
        if (this.refused.length > 40) this.refused.shift();
    }

    any() {
        return [...this.used.values()].some((row) => row.calls > 0 || row.ms > 0) || this.refused.length > 0;
    }

    snapshot() {
        const tools = [...this.used.entries()].map(([tool, row]) => {
            const budget = this.budgets[tool] ?? {};
            return {
                tool,
                calls: row.calls,
                ms: row.ms,
                ...(budget.calls ? { callLimit: budget.calls, callsPct: pct(row.calls, budget.calls) } : {}),
                ...(budget.ms ? { timeLimit: budget.ms, timePct: pct(row.ms, budget.ms) } : {}),
                warned: this.warned.has(tool),
            };
        });
        return { enabled: this.enabled, warnAt: this.warnAt, tools, refused: this.refused.length };
    }

    card() {
        if (!this.enabled || !this.any()) return null;
        const snapshot = this.snapshot();
        const percent = (value) => `${Math.round(value * 100)}%`;
        const rows = snapshot.tools.map((row) => [
            row.tool,
            String(row.calls),
            row.callLimit ? `${row.calls}/${row.callLimit}` : '—',
            row.timeLimit ? `${Math.round(row.ms / 1000)}s/${Math.round(row.timeLimit / 1000)}s` : '—',
            percent(Math.max(row.callsPct ?? 0, row.timePct ?? 0)),
        ]);
        const over = snapshot.tools.some((row) => (row.callsPct ?? 0) >= 1 || (row.timePct ?? 0) >= 1);
        const body = [
            `Per-tool budgets: ${snapshot.tools.length} tool${snapshot.tools.length === 1 ? '' : 's'} used${snapshot.refused ? `, ${snapshot.refused} call${snapshot.refused === 1 ? '' : 's'} refused` : ''}.`,
            `Warning at ${percent(this.warnAt)} of a quota; the loop refuses a call once a quota is fully consumed.`,
            '',
            '```agent-tool-budgets',
            JSON.stringify(snapshot),
            '```',
        ].join('\n');
        return {
            key: 'tool-budgets',
            title: 'Tool budgets',
            tone: over ? 'danger' : 'info',
            body,
            table: { columns: ['Tool', 'Calls', 'Call budget', 'Time budget', 'Used'], rows },
            facts: [
                { label: 'Warning line', value: percent(this.warnAt) },
                { label: 'Refused', value: String(snapshot.refused) },
            ],
        };
    }
}

/** The tool result a refused call gets: an instruction the model can act on, never a crash. */
export function refusalText(verdict, warnAt = DEFAULT_WARN_AT) {
    const quota = verdict.kind === 'calls' ? `${verdict.limit} call${verdict.limit === 1 ? '' : 's'}` : `${Math.round(verdict.limit / 1000)}s`;
    return `ERROR: the per-run budget for ${verdict.tool} is exhausted (${quota} used; refusal starts at 100%, warning at ${Math.round(warnAt * 100)}%). Work with what you have: use another tool, re-read an earlier result, or finish and state what is left.`;
}
