/**
 * Pure calculations behind the Activity dashboard: scorecards, failure clusters, cost forecast and the live run map.
 * Everything here takes plain data and a clock, so it is testable without a browser or an API.
 */

export const FAILURE_STATES = ['FAILED', 'TIMED_OUT'] as const;

export interface ObservabilityJob {
    id: string;
    state: string;
    repositoryFullName: string;
    sourceRef?: string | null;
    issueNumber?: number;
    issueTitle?: string | null;
    issueUrl?: string | null;
    pullRequestUrl?: string | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    parentJobId?: string | null;
    failureKind?: string | null;
    failureMessage?: string | null;
    createdAt: string;
    startedAt?: string | null;
    finishedAt?: string | null;
    durationMs?: number | null;
}

export interface ActiveRun {
    jobId: string;
    ref: string;
    title: string;
    state: string;
    repository: string;
    project: string;
    touched: string[];
    claimed: string[];
    parentJobId: string | null;
    startedAt: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const FINISHED = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT']);
const ACTIVE = new Set(['SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING']);

export function isFinished(state: string): boolean {
    return FINISHED.has(state);
}

export function isActive(state: string): boolean {
    return ACTIVE.has(state);
}

/** A finished job's duration: what the API recorded, or the timestamps when it did not. */
export function jobDurationMs(job: Pick<ObservabilityJob, 'durationMs' | 'startedAt' | 'finishedAt'>): number | null {
    if (typeof job.durationMs === 'number' && Number.isFinite(job.durationMs)) return Math.max(0, job.durationMs);
    if (!job.startedAt || !job.finishedAt) return null;
    const started = new Date(job.startedAt).getTime();
    const finished = new Date(job.finishedAt).getTime();
    if (Number.isNaN(started) || Number.isNaN(finished) || finished < started) return null;
    return finished - started;
}

export interface RunScorecard {
    total: number;
    finished: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    active: number;
    queued: number;
    successRate: number;
    failureRate: number;
    medianDurationMs: number | null;
    averageDurationMs: number | null;
    /** How many finished jobs contributed a duration. */
    durationSamples: number;
}

export function scoreJobs(jobs: ReadonlyArray<ObservabilityJob>): RunScorecard {
    const durations: number[] = [];
    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;
    let active = 0;
    let queued = 0;
    for (const job of jobs) {
        if (job.state === 'SUCCEEDED') succeeded += 1;
        else if (job.state === 'FAILED' || job.state === 'TIMED_OUT') failed += 1;
        else if (job.state === 'CANCELLED') cancelled += 1;
        else if (job.state === 'QUEUED') queued += 1;
        else if (isActive(job.state)) active += 1;
        if (isFinished(job.state)) {
            const value = jobDurationMs(job);
            if (value !== null) durations.push(value);
        }
    }
    const finished = succeeded + failed + cancelled;
    const sorted = [...durations].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length === 0 ? null : sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
    return {
        total: jobs.length,
        finished,
        succeeded,
        failed,
        cancelled,
        active,
        queued,
        successRate: finished ? succeeded / finished : 0,
        failureRate: finished ? failed / finished : 0,
        medianDurationMs: median,
        averageDurationMs: durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null,
        durationSamples: durations.length,
    };
}

/** Spend divided by successes; null when there is no spend or no success to divide it over. */
export function costPerSuccess(spendUsd: number | null | undefined, successes: number): number | null {
    if (!spendUsd || spendUsd <= 0 || successes <= 0) return null;
    return spendUsd / successes;
}

export interface FailureExample {
    id: string;
    ref: string;
    title: string;
    at: string;
}

export interface FailureCluster {
    key: string;
    failureKind: string;
    repository: string;
    model: string;
    count: number;
    firstAt: string;
    lastAt: string;
    examples: FailureExample[];
}

const refOf = (job: ObservabilityJob): string => job.sourceRef || `${job.repositoryFullName}#${job.issueNumber ?? '—'}`;

/** Recent failures grouped by cause + repository + model, worst first. */
export function clusterFailures(jobs: ReadonlyArray<ObservabilityJob>, limit = 8): FailureCluster[] {
    const clusters = new Map<string, FailureCluster>();
    for (const job of jobs) {
        if (!FAILURE_STATES.includes(job.state as (typeof FAILURE_STATES)[number]) && !job.failureKind) continue;
        const failureKind = job.failureKind || 'unknown';
        const model = job.agentModel || 'unknown';
        const key = `${failureKind}\u0000${job.repositoryFullName}\u0000${model}`;
        const at = job.finishedAt || job.createdAt;
        const existing = clusters.get(key);
        if (!existing) {
            clusters.set(key, {
                key,
                failureKind,
                repository: job.repositoryFullName,
                model,
                count: 1,
                firstAt: at,
                lastAt: at,
                examples: [{ id: job.id, ref: refOf(job), title: job.issueTitle || '', at }],
            });
            continue;
        }
        existing.count += 1;
        if (at < existing.firstAt) existing.firstAt = at;
        if (at > existing.lastAt) existing.lastAt = at;
        if (existing.examples.length < 3) existing.examples.push({ id: job.id, ref: refOf(job), title: job.issueTitle || '', at });
    }
    return [...clusters.values()].sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt)).slice(0, limit);
}

export interface BudgetWarning {
    scope: string;
    spentUsd: number;
    budgetUsd: number;
    percent: number;
    state: 'warn' | 'over';
}

export interface CostForecast {
    currency: string;
    monthToDateUsd: number;
    dailyAverageUsd: number;
    projectedUsd: number;
    daysElapsed: number;
    daysInMonth: number;
    daysLeft: number;
    budgetWarnings: BudgetWarning[];
    budgetsConfigured: boolean;
}

export interface CostForecastInput {
    currency: string;
    totals: { costUsd: number };
    byDay: ReadonlyArray<{ day: string; costUsd: number }>;
    byProject: ReadonlyArray<{ scope: string; monthCostUsd: number; budget: number | null; percent: number | null; state: 'ok' | 'warn' | 'over' }>;
    budgetsConfigured: boolean;
}

export function forecastCosts(input: CostForecastInput, now = new Date()): CostForecast {
    const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const daysElapsed = Math.max(1, input.byDay.length);
    const monthToDateUsd = input.totals.costUsd;
    const dailyAverageUsd = monthToDateUsd / daysElapsed;
    const budgetWarnings = input.byProject
        .filter((project): project is typeof project & { budget: number; state: 'warn' | 'over' } => project.budget !== null && project.budget > 0 && project.state !== 'ok')
        .map((project) => ({
            scope: project.scope,
            spentUsd: project.monthCostUsd,
            budgetUsd: project.budget,
            percent: project.percent ?? (project.monthCostUsd / project.budget) * 100,
            state: project.state,
        }))
        .sort((a, b) => (a.state === b.state ? b.percent - a.percent : a.state === 'over' ? -1 : 1));
    return {
        currency: input.currency,
        monthToDateUsd,
        dailyAverageUsd,
        projectedUsd: dailyAverageUsd * daysInMonth,
        daysElapsed,
        daysInMonth,
        daysLeft: Math.max(0, daysInMonth - daysElapsed),
        budgetWarnings,
        budgetsConfigured: input.budgetsConfigured,
    };
}

const STATE_ORDER = ['RUNNING', 'SCHEDULING', 'PROVISIONING', 'STARTING', 'VALIDATING', 'PUBLISHING', 'WAITING_FOR_INPUT'];
const stateRank = (state: string): number => {
    const index = STATE_ORDER.indexOf(state);
    return index === -1 ? STATE_ORDER.length : index;
};

export interface RunCard {
    jobId: string;
    ref: string;
    title: string;
    state: string;
    repository: string;
    /** How the agent runs (provider), when the recent list knows this job. */
    provider: string | null;
    model: string | null;
    /** Sub-agents of this job among the recent jobs loaded, newest first. */
    children: number;
    elapsedMs: number | null;
    touched: number;
    claimed: number;
    issueUrl: string | null;
    pullRequestUrl: string | null;
}

export interface RunStateGroup {
    state: string;
    runs: RunCard[];
}

export interface RunProjectGroup {
    project: string;
    count: number;
    states: RunStateGroup[];
}

/** Active jobs grouped by project, then by state; enriched with model and child counts from the recent list. */
export function buildRunMap(active: ReadonlyArray<ActiveRun>, recent: ReadonlyArray<ObservabilityJob>, now = Date.now()): RunProjectGroup[] {
    const byId = new Map(recent.map((job) => [job.id, job] as const));
    const childCounts = new Map<string, number>();
    for (const job of recent) if (job.parentJobId) childCounts.set(job.parentJobId, (childCounts.get(job.parentJobId) ?? 0) + 1);

    const projects = new Map<string, Map<string, RunCard[]>>();
    for (const job of active) {
        const known = byId.get(job.jobId);
        const started = job.startedAt ? new Date(job.startedAt).getTime() : Number.NaN;
        const elapsedMs = Number.isNaN(started) ? null : Math.max(0, now - started);
        const card: RunCard = {
            jobId: job.jobId,
            ref: job.ref,
            title: job.title,
            state: job.state,
            repository: job.repository,
            provider: known?.agentProvider ?? null,
            model: known?.agentModel ?? null,
            children: childCounts.get(job.jobId) ?? 0,
            elapsedMs,
            touched: job.touched.length,
            claimed: job.claimed.length,
            issueUrl: known?.issueUrl ?? null,
            pullRequestUrl: known?.pullRequestUrl ?? null,
        };
        const states = projects.get(job.project) ?? new Map<string, RunCard[]>();
        states.set(job.state, [...(states.get(job.state) ?? []), card]);
        projects.set(job.project, states);
    }

    return [...projects.entries()]
        .map(([project, states]) => {
            const groups = [...states.entries()]
                .map(([state, runs]) => ({ state, runs: runs.sort((a, b) => (a.elapsedMs ?? 0) < (b.elapsedMs ?? 0) ? 1 : -1) }))
                .sort((a, b) => stateRank(a.state) - stateRank(b.state) || a.state.localeCompare(b.state));
            return { project, count: groups.reduce((sum, group) => sum + group.runs.length, 0), states: groups };
        })
        .sort((a, b) => b.count - a.count || a.project.localeCompare(b.project));
}

/** Jobs created since the cost period opened, so scorecards can share the cost window without a second API. */
export function jobsSince(jobs: ReadonlyArray<ObservabilityJob>, since: string | null | undefined): ObservabilityJob[] {
    if (!since) return [...jobs];
    const start = new Date(since).getTime();
    if (Number.isNaN(start)) return [...jobs];
    return jobs.filter((job) => new Date(job.createdAt).getTime() >= start);
}

export function formatPercent(value: number | null | undefined, digits = 0): string {
    if (value === null || value === undefined || Number.isNaN(value)) return '—';
    return `${(value * 100).toFixed(digits)}%`;
}

export function formatUsd(value: number | null | undefined, currency = 'USD'): string {
    if (value === null || value === undefined || Number.isNaN(value)) return '—';
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value);
}

