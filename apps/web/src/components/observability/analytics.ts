/**
 * Local definitions and pure calculations for the extra observability panels: evaluation cases, A/B experiments,
 * prompt diffs, tool rollups, latency budgets, cost anomalies and trace steps.
 *
 * Nothing here calls the API. Every stored definition lives in this browser's localStorage; every calculation takes
 * plain data so it can be tested without a browser. Results derived from jobs are only shown when the data exists.
 */

import type { JobEvent, ToolPart } from '@/lib/session';
import { scoreJobs, type ObservabilityJob, type RunScorecard } from '@/lib/observability';

const EVAL_KEY = 'ap-observer-eval-cases';
const EXPERIMENT_KEY = 'ap-observer-experiments';
const BUDGET_KEY = 'ap-observer-latency-budgets';
const MAX_CASES = 40;
const MAX_EXPERIMENTS = 12;
const MAX_BUDGETS = 30;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const positiveNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

export function newLocalId(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function readJson(key: string): unknown {
    if (typeof window === 'undefined') return null;
    try {
        const raw = window.localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as unknown) : null;
    } catch {
        return null;
    }
}

function writeJson(key: string, value: unknown): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* storage blocked or full: the panel keeps the in-memory copy */
    }
}

/* ------------------------------------------------------------------ evaluation cases */

export interface EvalCase {
    id: string;
    name: string;
    /** The task or prompt to copy into Chat or a job. */
    task: string;
    /** Short, human-judged expectations. There is no automated runner. */
    checks: string[];
    createdAt: string;
    updatedAt: string;
}

function normalizeEvalCase(value: unknown): EvalCase | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = text(entry.id, 40);
    const name = text(entry.name, 80);
    const task = text(entry.task, 4000);
    if (!id || !name || !task) return null;
    const checks = Array.isArray(entry.checks) ? entry.checks.map((check) => text(check, 300)).filter(Boolean).slice(0, 12) : [];
    const createdAt = text(entry.createdAt, 40) || new Date().toISOString();
    return { id, name, task, checks, createdAt, updatedAt: text(entry.updatedAt, 40) || createdAt };
}

export function readEvalCases(): EvalCase[] {
    const parsed = readJson(EVAL_KEY);
    return Array.isArray(parsed) ? parsed.map(normalizeEvalCase).filter((entry): entry is EvalCase => Boolean(entry)).slice(0, MAX_CASES) : [];
}

export function writeEvalCases(list: EvalCase[]): void {
    writeJson(EVAL_KEY, list.slice(0, MAX_CASES));
}

/** Adds a case, or replaces the one whose id is supplied. Empty names and tasks are refused. */
export function upsertEvalCase(list: EvalCase[], input: { id?: string; name: string; task: string; checks: string[] }, now = new Date().toISOString()): EvalCase[] {
    const name = text(input.name, 80);
    const task = text(input.task, 4000);
    if (!name || !task) return list;
    const existing = input.id ? list.find((entry) => entry.id === input.id) : undefined;
    const id = existing?.id ?? (text(input.id, 40) || newLocalId('eval'));
    const entry: EvalCase = {
        id,
        name,
        task,
        checks: input.checks.map((check) => text(check, 300)).filter(Boolean).slice(0, 12),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    };
    return [entry, ...list.filter((saved) => saved.id !== entry.id)].slice(0, MAX_CASES);
}

export function removeEvalCase(list: EvalCase[], id: string): EvalCase[] {
    return list.filter((entry) => entry.id !== id);
}

/** What the copy button puts on the clipboard: the task plus the checks a person should judge. */
export function evalCopyText(entry: EvalCase): string {
    const checks = entry.checks.length ? entry.checks.map((check) => `- [ ] ${check}`).join('\n') : '- [ ] (no checks defined)';
    return `# Eval: ${entry.name}\n\n${entry.task}\n\n## Expected checks\n${checks}\n`;
}

/* ------------------------------------------------------------------ A/B experiments */

export type VariantKey = 'A' | 'B';

export interface Variant {
    key: VariantKey;
    /** The label a job may carry as `[label]` in its title/ref. */
    label: string;
    model: string;
    harness: string;
    promptLabel: string;
    promptVersion: string;
    prompt: string;
    toolPreset: string;
}

export interface Experiment {
    id: string;
    name: string;
    /** Salt for deterministic assignment by job id; changing it reshuffles the preview. */
    salt: string;
    variants: [Variant, Variant];
    createdAt: string;
}

export type ExperimentInput = { id?: string; name: string; salt?: string; variants: [Variant, Variant] };

function normalizeVariant(value: unknown, key: VariantKey): Variant | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const label = text(entry.label, 40);
    if (!label) return null;
    return {
        key,
        label,
        model: text(entry.model, 120),
        harness: text(entry.harness, 120),
        promptLabel: text(entry.promptLabel, 80) || label,
        promptVersion: text(entry.promptVersion, 40) || '1',
        prompt: text(entry.prompt, 8000),
        toolPreset: text(entry.toolPreset, 120),
    };
}

function normalizeExperiment(value: unknown): Experiment | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = text(entry.id, 40);
    const name = text(entry.name, 80);
    if (!id || !name || !Array.isArray(entry.variants) || entry.variants.length !== 2) return null;
    const a = normalizeVariant(entry.variants[0], 'A');
    const b = normalizeVariant(entry.variants[1], 'B');
    if (!a || !b) return null;
    return { id, name, salt: text(entry.salt, 80) || id, variants: [a, b], createdAt: text(entry.createdAt, 40) || new Date().toISOString() };
}

export function readExperiments(): Experiment[] {
    const parsed = readJson(EXPERIMENT_KEY);
    return Array.isArray(parsed) ? parsed.map(normalizeExperiment).filter((entry): entry is Experiment => Boolean(entry)).slice(0, MAX_EXPERIMENTS) : [];
}

export function writeExperiments(list: Experiment[]): void {
    writeJson(EXPERIMENT_KEY, list.slice(0, MAX_EXPERIMENTS));
}

export function upsertExperiment(list: Experiment[], input: ExperimentInput, now = new Date().toISOString()): Experiment[] {
    const name = text(input.name, 80);
    const a = normalizeVariant(input.variants[0], 'A');
    const b = normalizeVariant(input.variants[1], 'B');
    if (!name || !a || !b) return list;
    const existing = input.id ? list.find((entry) => entry.id === input.id) : undefined;
    const id = existing?.id ?? (text(input.id, 40) || newLocalId('exp'));
    const entry: Experiment = { id, name, salt: text(input.salt, 80) || existing?.salt || id, variants: [a, b], createdAt: existing?.createdAt ?? now };
    return [entry, ...list.filter((saved) => saved.id !== entry.id)].slice(0, MAX_EXPERIMENTS);
}

export function removeExperiment(list: Experiment[], id: string): Experiment[] {
    return list.filter((entry) => entry.id !== id);
}

/** FNV-1a over salt + job id. Stable across reloads and sessions, independent of job order. */
export function stableVariantIndex(jobId: string, salt = ''): 0 | 1 {
    let hash = 0x811c9dc5;
    const input = `${salt}\u0000${jobId}`;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return ((hash >>> 0) % 2) as 0 | 1;
}

export function previewAssignment(jobIds: ReadonlyArray<string>, salt = ''): { a: number; b: number } {
    const split = { a: 0, b: 0 };
    for (const id of jobIds) {
        if (stableVariantIndex(id, salt) === 0) split.a += 1;
        else split.b += 1;
    }
    return split;
}

/** A job carries a variant when its title/ref contains `[label]` or `label:`, or its model matches the variant's. */
export function variantForJob(job: Pick<ObservabilityJob, 'issueTitle' | 'sourceRef' | 'repositoryFullName' | 'agentModel'>, experiment: Experiment): VariantKey | null {
    const haystack = [job.issueTitle ?? '', job.sourceRef ?? '', job.repositoryFullName].join(' ').toLowerCase();
    const model = (job.agentModel ?? '').trim().toLowerCase();
    for (const variant of experiment.variants) {
        const label = variant.label.trim().toLowerCase();
        const tagged = Boolean(label) && (haystack.includes(`[${label}]`) || haystack.includes(`${label}:`));
        const modelMatches = Boolean(model) && Boolean(variant.model.trim()) && model === variant.model.trim().toLowerCase();
        if (tagged || modelMatches) return variant.key;
    }
    return null;
}

export interface VariantOutcome {
    key: VariantKey;
    label: string;
    total: number;
    score: RunScorecard;
}

export interface VariantComparison {
    rows: VariantOutcome[];
    labeled: number;
    unlabeled: number;
}

/** Recent outcomes grouped by the variant each job appears to carry. Unlabeled jobs are counted, never guessed. */
export function compareVariantOutcomes(jobs: ReadonlyArray<ObservabilityJob>, experiment: Experiment): VariantComparison {
    const buckets: Record<VariantKey, ObservabilityJob[]> = { A: [], B: [] };
    let unlabeled = 0;
    for (const job of jobs) {
        const key = variantForJob(job, experiment);
        if (key) buckets[key].push(job);
        else unlabeled += 1;
    }
    const rows = experiment.variants.map((variant) => ({ key: variant.key, label: variant.label, total: buckets[variant.key].length, score: scoreJobs(buckets[variant.key]) }));
    return { rows: rows as [VariantOutcome, VariantOutcome], labeled: buckets.A.length + buckets.B.length, unlabeled };
}

/* ------------------------------------------------------------------ prompt diff */

export type DiffLine = { type: 'same' | 'add' | 'remove'; text: string };

/** Line diff (LCS). Long inputs are capped so the comparison stays cheap; the UI says so. */
export function diffLines(before: string, after: string, maxLines = 200): DiffLine[] {
    const a = before.replace(/\r\n/g, '\n').split('\n').slice(0, maxLines);
    const b = after.replace(/\r\n/g, '\n').split('\n').slice(0, maxLines);
    const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    for (let left = 1; left <= a.length; left += 1) {
        for (let right = 1; right <= b.length; right += 1) {
            dp[left][right] = a[left - 1] === b[right - 1] ? dp[left - 1][right - 1] + 1 : Math.max(dp[left - 1][right], dp[left][right - 1]);
        }
    }
    const output: DiffLine[] = [];
    let left = a.length;
    let right = b.length;
    while (left > 0 && right > 0) {
        if (a[left - 1] === b[right - 1]) {
            output.push({ type: 'same', text: a[left - 1] });
            left -= 1;
            right -= 1;
        } else if (dp[left - 1][right] > dp[left][right - 1]) {
            output.push({ type: 'remove', text: a[left - 1] });
            left -= 1;
        } else {
            output.push({ type: 'add', text: b[right - 1] });
            right -= 1;
        }
    }
    while (left > 0) {
        output.push({ type: 'remove', text: a[left - 1] });
        left -= 1;
    }
    while (right > 0) {
        output.push({ type: 'add', text: b[right - 1] });
        right -= 1;
    }
    return output.reverse();
}

/* ------------------------------------------------------------------ tools */

export interface ToolSummary {
    name: string;
    calls: number;
    errors: number;
    /** Calls that reported a duration. */
    durations: number;
    totalMs: number;
    averageMs: number | null;
    maxMs: number | null;
}

type ToolLike = Pick<ToolPart, 'name' | 'status' | 'durationMs' | 'isError'>;

/** Per-tool calls, errors (including denials) and durations from one job's folded events. */
export function summarizeTools(tools: ReadonlyArray<ToolLike>): ToolSummary[] {
    const rows = new Map<string, ToolSummary>();
    for (const tool of tools) {
        const name = tool.name.trim() || 'tool';
        const row = rows.get(name) ?? { name, calls: 0, errors: 0, durations: 0, totalMs: 0, averageMs: null, maxMs: null };
        row.calls += 1;
        if (tool.isError || tool.status === 'denied') row.errors += 1;
        if (typeof tool.durationMs === 'number' && Number.isFinite(tool.durationMs) && tool.durationMs >= 0) {
            row.durations += 1;
            row.totalMs += tool.durationMs;
            row.maxMs = Math.max(row.maxMs ?? 0, tool.durationMs);
        }
        rows.set(name, row);
    }
    return [...rows.values()]
        .map((row) => ({ ...row, averageMs: row.durations ? row.totalMs / row.durations : null }))
        .sort((a, b) => b.calls - a.calls || b.errors - a.errors || a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------------ latency budgets */

export type BudgetScope = 'job' | 'tool';

export interface LatencyBudget {
    id: string;
    scope: BudgetScope;
    /** Tool name for tool budgets; empty for the job-total budget. */
    name: string;
    maxMs: number;
}

function normalizeBudget(value: unknown): LatencyBudget | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = text(entry.id, 40);
    const scope: BudgetScope = entry.scope === 'tool' ? 'tool' : 'job';
    const name = scope === 'tool' ? text(entry.name, 80) : '';
    const maxMs = positiveNumber(entry.maxMs);
    if (!id || !maxMs || maxMs > 86_400_000 || (scope === 'tool' && !name)) return null;
    return { id, scope, name, maxMs: Math.round(maxMs) };
}

export function readLatencyBudgets(): LatencyBudget[] {
    const parsed = readJson(BUDGET_KEY);
    return Array.isArray(parsed) ? parsed.map(normalizeBudget).filter((entry): entry is LatencyBudget => Boolean(entry)).slice(0, MAX_BUDGETS) : [];
}

export function writeLatencyBudgets(list: LatencyBudget[]): void {
    writeJson(BUDGET_KEY, list.slice(0, MAX_BUDGETS));
}

/** Adds or replaces a budget with the same scope and tool name; job-total budgets are unique. */
export function putLatencyBudget(list: LatencyBudget[], input: { id?: string; scope: BudgetScope; name?: string; maxMs: number }): LatencyBudget[] {
    const scope: BudgetScope = input.scope === 'tool' ? 'tool' : 'job';
    const name = scope === 'tool' ? text(input.name, 80) : '';
    const maxMs = positiveNumber(input.maxMs);
    if (!maxMs || maxMs > 86_400_000 || (scope === 'tool' && !name)) return list;
    const existing = input.id ? list.find((entry) => entry.id === input.id) : list.find((entry) => entry.scope === scope && entry.name.toLowerCase() === name.toLowerCase());
    const entry: LatencyBudget = { id: existing?.id ?? (text(input.id, 40) || newLocalId('budget')), scope, name, maxMs: Math.round(maxMs) };
    return [entry, ...list.filter((saved) => saved.id !== entry.id && !(saved.scope === entry.scope && saved.name.toLowerCase() === entry.name.toLowerCase()))].slice(0, MAX_BUDGETS);
}

export function removeLatencyBudget(list: LatencyBudget[], id: string): LatencyBudget[] {
    return list.filter((entry) => entry.id !== id);
}

export interface BudgetViolation {
    budget: LatencyBudget;
    actualMs: number;
    overMs: number;
    /** What the actual number covers (job total or tool average). */
    sample: string;
}

/** Compares stored thresholds with durations that exist. A tool with no timed calls cannot violate its budget. */
export function evaluateBudgets(budgets: ReadonlyArray<LatencyBudget>, input: { jobDurationMs: number | null; tools: ReadonlyArray<ToolSummary> }): BudgetViolation[] {
    const violations: BudgetViolation[] = [];
    for (const budget of budgets) {
        if (budget.scope === 'job') {
            if (typeof input.jobDurationMs !== 'number' || !Number.isFinite(input.jobDurationMs)) continue;
            if (input.jobDurationMs > budget.maxMs) violations.push({ budget, actualMs: input.jobDurationMs, overMs: input.jobDurationMs - budget.maxMs, sample: 'job total' });
            continue;
        }
        const tool = input.tools.find((entry) => entry.name.toLowerCase() === budget.name.toLowerCase());
        if (!tool || tool.averageMs === null) continue;
        if (tool.averageMs > budget.maxMs) violations.push({ budget, actualMs: tool.averageMs, overMs: tool.averageMs - budget.maxMs, sample: `${tool.calls} call${tool.calls === 1 ? '' : 's'}, average` });
    }
    return violations.sort((a, b) => b.overMs - a.overMs);
}

/* ------------------------------------------------------------------ cost anomalies */

export interface DailySpend {
    day: string;
    costUsd: number;
}

export interface CostAnomaly {
    day: string;
    costUsd: number;
    baselineUsd: number;
    /** Spend divided by baseline; null when the baseline was zero. */
    ratio: number | null;
    excessUsd: number;
}

export interface CostAnomalyOptions {
    baselineDays?: number;
    multiplier?: number;
    minUsd?: number;
}

/** Days whose spend is above a rolling baseline of the previous reported days. Newest first. */
export function detectCostAnomalies(byDay: ReadonlyArray<DailySpend>, options: CostAnomalyOptions = {}): CostAnomaly[] {
    const baselineDays = Math.max(1, Math.round(options.baselineDays ?? 7));
    const multiplier = options.multiplier ?? 1.5;
    const minUsd = options.minUsd ?? 1;
    const points = byDay
        .filter((entry) => Boolean(entry.day) && Number.isFinite(entry.costUsd) && entry.costUsd >= 0)
        .slice()
        .sort((a, b) => a.day.localeCompare(b.day));
    const anomalies: CostAnomaly[] = [];
    for (let index = baselineDays; index < points.length; index += 1) {
        const window = points.slice(index - baselineDays, index);
        if (!window.length) continue;
        const baselineUsd = window.reduce((sum, entry) => sum + entry.costUsd, 0) / window.length;
        const point = points[index];
        const triggered = point.costUsd >= baselineUsd * multiplier && point.costUsd - baselineUsd >= minUsd;
        if (!triggered) continue;
        anomalies.push({ day: point.day, costUsd: point.costUsd, baselineUsd, ratio: baselineUsd > 0 ? point.costUsd / baselineUsd : null, excessUsd: point.costUsd - baselineUsd });
    }
    return anomalies.sort((a, b) => b.day.localeCompare(a.day)).slice(0, 10);
}

/* ------------------------------------------------------------------ trace steps */

export interface TraceStep {
    id: string;
    seq: number;
    type: string;
    level: string;
    at: string;
    message: string | null;
    detail: string;
}

/** One ordered, read-only step per job event. The payload is compacted and capped. */
export function traceSteps(events: ReadonlyArray<JobEvent>, detailLimit = 600): TraceStep[] {
    return [...events]
        .sort((a, b) => a.seq - b.seq)
        .map((event) => {
            let detail = '';
            if (event.payload) {
                try {
                    detail = JSON.stringify(event.payload);
                } catch {
                    detail = '[unserializable payload]';
                }
                if (detail.length > detailLimit) detail = `${detail.slice(0, detailLimit)}…`;
            }
            return { id: event.id, seq: event.seq, type: event.type, level: event.level, at: event.createdAt, message: event.message, detail };
        });
}
