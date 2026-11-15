import { priceFor, type ModelPrice } from '@agent-platform/api-contracts';

/**
 * Pure economics behind the Capacity & Economics dashboard. Everything here is a calculation over plain data: the page
 * supplies jobs, costs, prices and events, and these helpers turn them into load, wait, chargeback, optimizer, waste,
 * queue and cancellation estimates. No I/O, no React, no clock except an explicit `now`.
 *
 * Every estimate says so in its name or its result: a missing price, cost or duration is unknown, never zero.
 */

const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT']);
const ACTIVE = new Set(['SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING']);

export interface CapacityJob {
    id: string;
    state: string;
    createdAt: string;
    startedAt?: string | null;
    finishedAt?: string | null;
    durationMs?: number | null;
    sourceScope?: string | null;
    repositoryFullName?: string | null;
    project?: string | null;
    trigger?: string | null;
    triggerActor?: string | null;
    agentModel?: string | null;
    agentProvider?: string | null;
    parentJobId?: string | null;
}

export const projectOf = (job: Pick<CapacityJob, 'project' | 'sourceScope' | 'repositoryFullName'>): string =>
    job.project?.trim() || job.sourceScope?.trim() || job.repositoryFullName?.trim() || 'Unknown project';

export interface ProjectLoad {
    project: string;
    active: number;
    queued: number;
    waiting: number;
    total: number;
}

/** Active and queued runs per project, from the recent jobs the page already loaded. Sub-agents are ordinary jobs. */
export function projectLoad(jobs: ReadonlyArray<CapacityJob>): ProjectLoad[] {
    const projects = new Map<string, ProjectLoad>();
    for (const job of jobs) {
        const project = projectOf(job);
        const row = projects.get(project) ?? { project, active: 0, queued: 0, waiting: 0, total: 0 };
        row.total += 1;
        if (job.state === 'QUEUED') row.queued += 1;
        else if (ACTIVE.has(job.state)) {
            row.active += 1;
            if (job.state === 'WAITING_FOR_INPUT') row.waiting += 1;
        }
        projects.set(project, row);
    }
    return [...projects.values()].sort((a, b) => b.active + b.queued - (a.active + a.queued) || a.project.localeCompare(b.project));
}

const percentile = (sorted: ReadonlyArray<number>, fraction: number): number | null => {
    if (!sorted.length) return null;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
};

export interface QueueWait {
    project: string;
    samples: number;
    medianMs: number | null;
    p90Ms: number | null;
    /** Oldest wait in the sample, useful to spot a queue that has been stuck. */
    maxMs: number | null;
}

/**
 * Time between creation and start for jobs that did start, grouped by project. This is an observed wait, not a promise:
 * a project with no started job has no estimate.
 */
export function queueWaitEstimates(jobs: ReadonlyArray<CapacityJob>, now = Date.now(), windowHours = 168): QueueWait[] {
    const since = now - Math.max(1, windowHours) * 60 * 60 * 1000;
    const byProject = new Map<string, number[]>();
    for (const job of jobs) {
        if (!job.startedAt) continue;
        const created = new Date(job.createdAt).getTime();
        const started = new Date(job.startedAt).getTime();
        if (Number.isNaN(created) || Number.isNaN(started) || created < since || started < created) continue;
        const project = projectOf(job);
        byProject.set(project, [...(byProject.get(project) ?? []), started - created]);
    }
    return [...byProject.entries()]
        .map(([project, waits]) => {
            const sorted = [...waits].sort((a, b) => a - b);
            return { project, samples: sorted.length, medianMs: percentile(sorted, 0.5), p90Ms: percentile(sorted, 0.9), maxMs: sorted[sorted.length - 1] ?? null };
        })
        .sort((a, b) => (b.medianMs ?? 0) - (a.medianMs ?? 0) || a.project.localeCompare(b.project));
}

// ---------------------------------------------------------------- cost model

export interface CostModelInput {
    currency: string;
    /** Month-to-date spend, as the costs API reports it. */
    totalCostUsd: number;
    byDay: ReadonlyArray<{ day: string; costUsd: number }>;
    byProject: ReadonlyArray<{ scope: string; monthCostUsd: number; budget: number | null; percent: number | null; state: 'ok' | 'warn' | 'over' }>;
    /** Successes in the same window; the denominator of cost per success. */
    successes: number;
    budgetsConfigured: boolean;
}

export interface BudgetWarning {
    scope: string;
    spentUsd: number;
    budgetUsd: number;
    percent: number;
    state: 'warn' | 'over';
}

export interface CostModel {
    currency: string;
    totalUsd: number;
    successes: number;
    costPerSuccessUsd: number | null;
    dailyAverageUsd: number;
    projectedMonthUsd: number;
    daysElapsed: number;
    daysInMonth: number;
    daysLeft: number;
    budgetWarnings: BudgetWarning[];
    budgetsConfigured: boolean;
}

/** Daily average and month-end forecast from month-to-date spend. Days with no spend still count as elapsed days. */
export function costModel(input: CostModelInput, now = new Date()): CostModel {
    const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const daysElapsed = Math.max(1, input.byDay.length);
    const dailyAverageUsd = input.totalCostUsd / daysElapsed;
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
        totalUsd: input.totalCostUsd,
        successes: input.successes,
        costPerSuccessUsd: input.totalCostUsd > 0 && input.successes > 0 ? input.totalCostUsd / input.successes : null,
        dailyAverageUsd,
        projectedMonthUsd: dailyAverageUsd * daysInMonth,
        daysElapsed,
        daysInMonth,
        daysLeft: Math.max(0, daysInMonth - daysElapsed),
        budgetWarnings,
        budgetsConfigured: input.budgetsConfigured,
    };
}

// ---------------------------------------------------------------- chargeback

export type ChargebackDimension = 'project' | 'model' | 'trigger' | 'actor';

export interface ChargebackRow {
    project: string;
    model: string;
    trigger: string;
    actor: string;
    jobs: number;
    knownCostUsd: number;
    unpricedJobs: number;
    /** Fields that had no value in every job of the group. They render as “Unknown”, never as a guessed value. */
    unknown: ChargebackDimension[];
}

export interface Chargeback {
    rows: ChargebackRow[];
    totals: { jobs: number; knownCostUsd: number; unpricedJobs: number };
}

const valueOf = (value: string | null | undefined): { value: string; unknown: boolean } => {
    const trimmed = value?.trim();
    return trimmed ? { value: trimmed, unknown: false } : { value: 'Unknown', unknown: true };
};

/**
 * Chargeback by project, model, trigger and actor. Cost comes from whatever cost rows the caller could join by job id;
 * every job without one is counted as unpriced instead of being given an estimated cost.
 */
export function chargeback(jobs: ReadonlyArray<CapacityJob>, costByJob: ReadonlyMap<string, number | null>, limit = 200): Chargeback {
    const groups = new Map<string, { row: ChargebackRow; unknown: Set<ChargebackDimension> }>();
    for (const job of jobs) {
        const project = valueOf(projectOf(job));
        const model = valueOf(job.agentModel);
        const trigger = valueOf(job.trigger);
        const actor = valueOf(job.triggerActor);
        const key = [project.value, model.value, trigger.value, actor.value].join('\u0000');
        const group = groups.get(key) ?? {
            row: { project: project.value, model: model.value, trigger: trigger.value, actor: actor.value, jobs: 0, knownCostUsd: 0, unpricedJobs: 0, unknown: [] },
            unknown: new Set<ChargebackDimension>(),
        };
        group.row.jobs += 1;
        if (project.unknown) group.unknown.add('project');
        if (model.unknown) group.unknown.add('model');
        if (trigger.unknown) group.unknown.add('trigger');
        if (actor.unknown) group.unknown.add('actor');
        const cost = costByJob.get(job.id);
        if (typeof cost === 'number' && Number.isFinite(cost)) group.row.knownCostUsd += cost;
        else group.row.unpricedJobs += 1;
        groups.set(key, group);
    }
    const rows = [...groups.values()]
        .map(({ row, unknown }) => ({ ...row, unknown: [...unknown] }))
        .sort((a, b) => b.knownCostUsd - a.knownCostUsd || b.jobs - a.jobs || a.project.localeCompare(b.project))
        .slice(0, limit);
    return {
        rows,
        totals: {
            jobs: jobs.length,
            knownCostUsd: rows.reduce((sum, row) => sum + row.knownCostUsd, 0),
            unpricedJobs: rows.reduce((sum, row) => sum + row.unpricedJobs, 0),
        },
    };
}

// ---------------------------------------------------------------- model optimizer

export interface ModelUsage {
    provider: string;
    model: string;
    tokens: number;
    costUsd: number;
    /** Share of tokens assumed to be input tokens; the costs API reports one total. Defaults to 0.75. */
    inputShare?: number;
}

export interface ModelSuggestion {
    fromProvider: string;
    fromModel: string;
    toModel: string;
    observedCostUsd: number;
    estimatedCostUsd: number;
    savingsUsd: number;
    savingsPercent: number;
    /** Why the number is an estimate: the assumed token mix. */
    basis: string;
}

/**
 * Suggests configured, cheaper models for the token volume an observed model already produced. It only uses prices the
 * operator configured and the aggregate token total: no caching, retries, quality or context-length effects.
 */
export function optimizeModels(models: ReadonlyArray<ModelUsage>, prices: ReadonlyArray<ModelPrice>, options: { inputShare?: number; limit?: number } = {}): ModelSuggestion[] {
    const inputShare = Math.min(1, Math.max(0, options.inputShare ?? 0.75));
    const candidates = prices.filter((price) => price.model !== '*' && !price.model.endsWith('*'));
    const suggestions: ModelSuggestion[] = [];
    for (const usage of models) {
        if (!usage.tokens || usage.tokens <= 0 || !usage.costUsd || usage.costUsd <= 0) continue;
        const current = priceFor(prices, usage.model);
        if (!current) continue;
        const share = Math.min(1, Math.max(0, usage.inputShare ?? inputShare));
        for (const candidate of candidates) {
            if (candidate.model.toLowerCase() === usage.model.toLowerCase()) continue;
            const estimatedCostUsd = (usage.tokens * (share * candidate.inputPerMillion + (1 - share) * candidate.outputPerMillion)) / 1_000_000;
            if (estimatedCostUsd >= usage.costUsd) continue;
            suggestions.push({
                fromProvider: usage.provider,
                fromModel: usage.model,
                toModel: candidate.model,
                observedCostUsd: usage.costUsd,
                estimatedCostUsd,
                savingsUsd: usage.costUsd - estimatedCostUsd,
                savingsPercent: (usage.costUsd - estimatedCostUsd) / usage.costUsd,
                basis: `${Math.round(share * 100)}% input tokens, configured prices, same token volume`,
            });
        }
    }
    return suggestions
        .sort((a, b) => b.savingsUsd - a.savingsUsd)
        .slice(0, Math.max(1, options.limit ?? 8));
}

// ---------------------------------------------------------------- waste detector

export interface WasteEvent {
    type: string;
    payload?: Record<string, unknown> | null;
    createdAt?: string | null;
}

export type WasteKind = 'repeated-read' | 'repeated-tool' | 'redundant-tests';

export interface WasteFinding {
    kind: WasteKind;
    /** What repeated: a path, a command, a search pattern. */
    target: string;
    /** How many times it happened. */
    count: number;
    /** Calls that could have been avoided: count − 1. */
    extraCalls: number;
    label: string;
}

const TOOL_KINDS = new Set(['read', 'search', 'find', 'list', 'shell', 'git', 'other']);
const TEST_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:vitest|jest|pytest|go\s+test|cargo\s+test|mvn\s+test|gradle\s+test|phpunit|rspec)\b/i;

const recordOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const textOf = (...values: unknown[]): string => values.find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim() ?? '';

const parseInput = (raw: unknown): Record<string, unknown> => {
    if (typeof raw === 'string') {
        try {
            return recordOf(JSON.parse(raw));
        } catch {
            return {};
        }
    }
    return recordOf(raw);
};

const toolKindOf = (name: string): string => {
    const n = name.trim();
    if (/^mcp__/.test(n)) return 'other';
    if (/^(bash|run_command|run_in_terminal|shell|exec|execute)$/i.test(n)) return 'shell';
    if (/^(read|read_file|view|cat)$/i.test(n)) return 'read';
    if (/^(grep|search|grep_search|rg|semantic_search)$/i.test(n)) return 'search';
    if (/^(glob|find_files|file_search)$/i.test(n)) return 'find';
    if (/^(ls|list|list_files|list_dir)$/i.test(n)) return 'list';
    if (/^git_/i.test(n)) return 'git';
    return 'other';
};

const targetOf = (kind: string, input: Record<string, unknown>): string =>
    kind === 'shell'
        ? textOf(input.command, input.cmd).replace(/\s+/g, ' ')
        : kind === 'read'
          ? textOf(input.path, input.file_path, input.filePath)
          : kind === 'search' || kind === 'find'
            ? textOf(input.pattern, input.query)
            : textOf(input.path, input.file_path, input.filePath, input.command, input.query);

/**
 * Repeated reads and identical tool calls in a job's events, plus a heuristic for test commands run more than once.
 * Only tool starts are counted (the host may also emit completions); malformed payloads are ignored.
 */
export function detectWaste(events: ReadonlyArray<WasteEvent>): WasteFinding[] {
    const calls = new Map<string, { kind: string; name: string; target: string; count: number }>();
    const tests: string[] = [];
    for (const event of events) {
        if (event.type !== 'agent.tool.started') continue;
        const payload = recordOf(event.payload);
        const name = textOf(payload.toolName, payload.name, 'tool');
        const kind = toolKindOf(name);
        if (!TOOL_KINDS.has(kind)) continue;
        const input = parseInput(payload.input);
        const target = targetOf(kind, input);
        if (kind === 'shell' && TEST_COMMAND.test(target)) {
            tests.push(target);
            continue;
        }
        const key = `${name}\u0000${target}`;
        const call = calls.get(key) ?? { kind, name, target, count: 0 };
        call.count += 1;
        calls.set(key, call);
    }
    const findings: WasteFinding[] = [];
    for (const call of calls.values()) {
        if (call.count < 2) continue;
        const target = call.target || call.name;
        findings.push({
            kind: call.kind === 'read' ? 'repeated-read' : 'repeated-tool',
            target,
            count: call.count,
            extraCalls: call.count - 1,
            label: call.kind === 'read' ? `Read ${target} ${call.count}×` : `Called ${call.name}${call.target ? ` on ${target}` : ''} ${call.count}×`,
        });
    }
    if (tests.length > 1) {
        findings.push({
            kind: 'redundant-tests',
            target: tests[0] ?? 'test command',
            count: tests.length,
            extraCalls: tests.length - 1,
            label: `Ran tests ${tests.length}× (heuristic)`,
        });
    }
    return findings.sort((a, b) => b.extraCalls - a.extraCalls || a.kind.localeCompare(b.kind)).slice(0, 12);
}

// ---------------------------------------------------------------- capacity forecast

export interface QueueForecastInput {
    arrivalsPerHour: number;
    concurrency: number;
    avgServiceMinutes: number;
    currentQueue: number;
    horizonHours?: number;
    stepMinutes?: number;
}

export interface QueuePoint {
    minute: number;
    queue: number;
    running: number;
    /** Queue plus running: everything competing for a worker. */
    backlog: number;
}

export interface CapacityForecast {
    utilization: number;
    saturated: boolean;
    projectedEndQueue: number;
    projectedPeakQueue: number;
    estimatedWaitMinutes: number;
    series: QueuePoint[];
}

/**
 * Deterministic fluid approximation of a worker pool: arrivals are spread evenly, completions use the average service
 * time, and at most `concurrency` jobs run at once. It is a planning model, not a queue simulator: variance, priorities,
 * retries and jobs that need more than one worker are not modelled.
 */
export function forecastQueue(input: QueueForecastInput): CapacityForecast {
    const horizonHours = Math.max(0, input.horizonHours ?? 8);
    const stepMinutes = Math.max(1, input.stepMinutes ?? 10);
    const concurrency = Math.max(0, input.concurrency);
    const serviceMinutes = Math.max(0.1, input.avgServiceMinutes);
    const arrivalsPerMinute = Math.max(0, input.arrivalsPerHour) / 60;
    const servicePerMinute = 1 / serviceMinutes;
    const offeredLoad = Math.max(0, input.arrivalsPerHour) * (serviceMinutes / 60);
    const utilization = concurrency > 0 ? offeredLoad / concurrency : Number.POSITIVE_INFINITY;
    const saturated = concurrency <= 0 || utilization >= 1;
    const steps = Math.max(1, Math.ceil((horizonHours * 60) / stepMinutes));
    let running = Math.min(concurrency, Math.max(0, input.currentQueue));
    let queue = Math.max(0, input.currentQueue) - running;
    const series: QueuePoint[] = [{ minute: 0, queue, running, backlog: queue + running }];
    let peak = queue;
    for (let step = 1; step <= steps; step += 1) {
        const minutes = Math.min(stepMinutes, horizonHours * 60 - (step - 1) * stepMinutes);
        const arrivals = arrivalsPerMinute * minutes;
        const completions = Math.min(running, running * servicePerMinute * minutes);
        running = Math.max(0, running - completions);
        // Fluid model: arrivals may start in the same step when a worker is free, so a lightly loaded pool stays at 0.
        const available = queue + arrivals;
        const started = Math.min(available, Math.max(0, concurrency - running));
        running += started;
        queue = available - started;
        peak = Math.max(peak, queue);
        series.push({ minute: Math.round(step * stepMinutes), queue, running, backlog: queue + running });
    }
    return {
        utilization,
        saturated,
        projectedEndQueue: queue,
        projectedPeakQueue: peak,
        estimatedWaitMinutes: concurrency > 0 ? Math.max(0, queue) * serviceMinutes / Math.max(1, concurrency) : Number.POSITIVE_INFINITY,
        series,
    };
}

// ---------------------------------------------------------------- cancellation economics

export interface CancellationInput {
    elapsedMs: number | null;
    timeoutMs?: number | null;
    spentUsd: number | null;
    /** Average recorded cost of a successful job, when there is one. */
    averageCostUsd: number | null;
    /** Typical duration of a successful job, used to project the total at the current burn. */
    averageDurationMs: number | null;
    successRate?: number | null;
}

export interface CancellationEconomics {
    available: boolean;
    elapsedMinutes: number | null;
    expectedTotalUsd: number | null;
    remainingUsd: number | null;
    restartUsd: number | null;
    /** Restart cost divided by the observed success rate, so a flaky project does not look cheap to restart. */
    restartExpectedUsd: number | null;
    recommendation: 'cancel' | 'keep' | 'unknown';
    reason: string;
}

/**
 * Compares finishing a running job with cancelling and starting over. Spend is assumed to grow linearly; the observed
 * success rate raises the expected cost of a restart. Unknown cost is unknown, not zero.
 */
export function cancellationEconomics(input: CancellationInput): CancellationEconomics {
    const unavailable = (reason: string): CancellationEconomics => ({ available: false, elapsedMinutes: null, expectedTotalUsd: null, remainingUsd: null, restartUsd: null, restartExpectedUsd: null, recommendation: 'unknown', reason });
    if (input.spentUsd === null || !Number.isFinite(input.spentUsd) || input.spentUsd <= 0) return unavailable('No cost has been recorded for this job yet.');
    if (input.elapsedMs === null || !Number.isFinite(input.elapsedMs) || input.elapsedMs <= 0) return unavailable('The job has no start time yet.');
    const typical = input.averageDurationMs && input.averageDurationMs > 0 ? input.averageDurationMs : input.timeoutMs && input.timeoutMs > 0 ? input.timeoutMs : null;
    const progress = typical ? Math.min(1, Math.max(0.05, input.elapsedMs / typical)) : 1;
    const expectedTotalUsd = input.spentUsd / progress;
    const remainingUsd = Math.max(0, expectedTotalUsd - input.spentUsd);
    const restartUsd = input.averageCostUsd && input.averageCostUsd > 0 ? input.averageCostUsd : expectedTotalUsd;
    const successRate = input.successRate === null || input.successRate === undefined ? null : Math.min(1, Math.max(0.05, input.successRate));
    const restartExpectedUsd = successRate ? restartUsd / successRate : restartUsd;
    const recommendation = remainingUsd > restartExpectedUsd * 1.1 ? 'cancel' : 'keep';
    return {
        available: true,
        elapsedMinutes: input.elapsedMs / 60_000,
        expectedTotalUsd,
        remainingUsd,
        restartUsd,
        restartExpectedUsd,
        recommendation,
        reason:
            recommendation === 'cancel'
                ? 'Finishing is estimated to cost more than cancelling and starting over.'
                : 'Finishing is estimated to cost no more than a restart.',
    };
}
