import { AGENT_JOB_STATES, TERMINAL_STATES, type AgentJobState } from '@/modules/agent-jobs/interfaces/agent-job-state';

/**
 * Prometheus text exposition (format 0.0.4), hand-written so the API exports standard metrics
 * without a metrics library.
 *
 * Everything here is pure: the collector reads the database/runtime, `normalizeSnapshot` fills the
 * gaps, `renderMetrics` writes the text. Labels are a closed set of lifecycle states, outcomes,
 * token directions and the runtime name — never a repository, prompt or secret.
 */
export const METRICS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

/** Rows as the collector read them, before zero-filling and age arithmetic. */
export interface RawMetricsSnapshot {
    now: Date;
    uptimeSeconds: number;
    jobsByState: ReadonlyArray<{ state: string; total: number | null }>;
    /** Claimable queued jobs: `QUEUED` and not paused. */
    queued: { total: number | null; oldestCreatedAt: Date | null };
    /** Jobs that reached a terminal state after this process started. */
    finished: ReadonlyArray<{ state: string; total: number | null }>;
    /** `tool.started` / `turn.completed` events after this process started. */
    events: ReadonlyArray<{ type: string; total: number | null }>;
    costs: { usd: number | null; input: number | null; output: number | null; cached: number | null };
    schedules: { enabled: number | null; due: number | null };
    schedulerEnabled: boolean;
    runtime: { name: string; up: boolean };
}

export interface MetricsSnapshot {
    uptimeSeconds: number;
    jobsByState: Record<AgentJobState, number>;
    queued: number;
    /** null = nothing queued. */
    oldestQueuedAgeSeconds: number | null;
    finishedSinceBoot: Partial<Record<AgentJobState, number>>;
    toolCallsSinceBoot: number;
    stepsSinceBoot: number;
    costUsd: number | null;
    tokens: { input: number; output: number; cached: number };
    schedules: { enabled: number; due: number };
    schedulerEnabled: boolean;
    runtime: { name: string; up: boolean };
}

const nonNegative = (value: number | null | undefined): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;

/** Zero-fills every bounded label so a missing row never makes a series disappear between scrapes. */
export function normalizeSnapshot(raw: RawMetricsSnapshot): MetricsSnapshot {
    const jobsByState = Object.fromEntries(AGENT_JOB_STATES.map((state) => [state, 0])) as Record<AgentJobState, number>;
    for (const row of raw.jobsByState) {
        if (row.state in jobsByState) jobsByState[row.state as AgentJobState] = nonNegative(row.total);
    }

    const finishedSinceBoot: Partial<Record<AgentJobState, number>> = {};
    for (const state of TERMINAL_STATES) finishedSinceBoot[state] = 0;
    for (const row of raw.finished) {
        if (row.state in finishedSinceBoot) finishedSinceBoot[row.state as AgentJobState] = nonNegative(row.total);
    }

    const events = new Map(raw.events.map((row) => [row.type, nonNegative(row.total)]));
    const age = raw.queued.oldestCreatedAt ? (raw.now.getTime() - raw.queued.oldestCreatedAt.getTime()) / 1000 : null;

    return {
        uptimeSeconds: nonNegative(raw.uptimeSeconds),
        jobsByState,
        queued: nonNegative(raw.queued.total),
        oldestQueuedAgeSeconds: age === null ? null : Math.max(0, age),
        finishedSinceBoot,
        toolCallsSinceBoot: events.get('tool.started') ?? 0,
        stepsSinceBoot: events.get('turn.completed') ?? 0,
        costUsd: raw.costs.usd === null ? null : nonNegative(raw.costs.usd),
        tokens: { input: nonNegative(raw.costs.input), output: nonNegative(raw.costs.output), cached: nonNegative(raw.costs.cached) },
        schedules: { enabled: nonNegative(raw.schedules.enabled), due: nonNegative(raw.schedules.due) },
        schedulerEnabled: raw.schedulerEnabled,
        runtime: raw.runtime,
    };
}

/** `\`, `"` and a newline are the only characters the exposition format requires escaping in a label value. */
export function escapeLabelValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

/** Fixed-point with trailing zeros trimmed: no exponent notation, stable bytes for tests. */
export function formatNumber(value: number, precision = 3): string {
    if (!Number.isFinite(value)) return '0';
    const fixed = value.toFixed(precision);
    return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

const sample = (name: string, labels: Record<string, string>, value: number, precision = 3): string => {
    const rendered = Object.entries(labels)
        .map(([key, label]) => `${key}="${escapeLabelValue(label)}"`)
        .join(',');
    return `${name}${rendered ? `{${rendered}}` : ''} ${formatNumber(value, precision)}`;
};

const OUTCOMES: ReadonlyArray<[string, AgentJobState]> = [
    ['succeeded', 'SUCCEEDED'],
    ['failed', 'FAILED'],
    ['cancelled', 'CANCELLED'],
    ['timed_out', 'TIMED_OUT'],
];

/** Renders a complete exposition document. Family and series order are fixed for snapshot tests. */
export function renderMetrics(snapshot: MetricsSnapshot): string {
    const lines: string[] = [];
    const family = (name: string, type: 'gauge' | 'counter', help: string, samples: string[]) => {
        lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples);
    };

    family('agent_jobs_state', 'gauge', 'Agent jobs by lifecycle state.', AGENT_JOB_STATES.map((state) => sample('agent_jobs_state', { state }, snapshot.jobsByState[state])));
    family('agent_jobs_queued', 'gauge', 'Claimable jobs waiting for a worker (paused jobs excluded).', [sample('agent_jobs_queued', {}, snapshot.queued)]);
    family('agent_jobs_oldest_queued_age_seconds', 'gauge', 'Age of the oldest claimable queued job in seconds (0 when none).', [
        sample('agent_jobs_oldest_queued_age_seconds', {}, snapshot.oldestQueuedAgeSeconds ?? 0),
    ]);
    family(
        'agent_jobs_finished_total',
        'counter',
        'Jobs that reached a terminal state since this process started.',
        OUTCOMES.map(([outcome, state]) => sample('agent_jobs_finished_total', { outcome }, snapshot.finishedSinceBoot[state] ?? 0)),
    );
    family('agent_jobs_tool_calls_total', 'counter', 'Agent tool calls since this process started.', [sample('agent_jobs_tool_calls_total', {}, snapshot.toolCallsSinceBoot)]);
    family('agent_jobs_steps_total', 'counter', 'Completed agent turns since this process started.', [sample('agent_jobs_steps_total', {}, snapshot.stepsSinceBoot)]);
    family('agent_jobs_cost_usd_total', 'gauge', 'Recorded model cost in USD across all jobs (unpriced jobs excluded).', [
        sample('agent_jobs_cost_usd_total', {}, snapshot.costUsd ?? 0, 6),
    ]);
    family(
        'agent_jobs_tokens_total',
        'gauge',
        'Recorded model tokens across all jobs.',
        (['input', 'output', 'cached'] as const).map((direction) => sample('agent_jobs_tokens_total', { direction }, snapshot.tokens[direction])),
    );
    family('agent_schedules_enabled', 'gauge', 'Enabled schedules.', [sample('agent_schedules_enabled', {}, snapshot.schedules.enabled)]);
    family('agent_schedules_due', 'gauge', 'Enabled schedules whose next run is due.', [sample('agent_schedules_due', {}, snapshot.schedules.due)]);
    family('agent_scheduler_enabled', 'gauge', 'Whether the job scheduler runs on this controller (AGENT_ENABLED).', [
        sample('agent_scheduler_enabled', {}, snapshot.schedulerEnabled ? 1 : 0),
    ]);
    family('agent_runtime_up', 'gauge', 'Whether the worker runtime health probe answered OK (1) or not (0).', [
        sample('agent_runtime_up', { runtime: snapshot.runtime.name }, snapshot.runtime.up ? 1 : 0),
    ]);
    family('agent_api_uptime_seconds', 'gauge', 'Seconds since this API process started.', [sample('agent_api_uptime_seconds', {}, snapshot.uptimeSeconds)]);

    return `${lines.join('\n')}\n`;
}
