/**
 * Daily/weekly digest aggregation: activity by project, failures, cost and pending decisions.
 * Pure and clock-injected, so the numbers can be tested without a browser or an API. Every figure
 * comes from the jobs, costs and approval data passed in; nothing is invented and nothing is sent.
 */

export type DigestPeriod = 'day' | 'week';

export const DIGEST_WINDOW_MS: Record<DigestPeriod, number> = {
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
};

export const DIGEST_PERIOD_LABEL: Record<DigestPeriod, string> = { day: 'Daily', week: 'Weekly' };

export interface DigestJob {
    id: string;
    state: string;
    repositoryFullName: string;
    sourceRef?: string | null;
    issueTitle?: string | null;
    failureKind?: string | null;
    failureMessage?: string | null;
    createdAt: string;
}

export interface DigestDecision {
    type: string;
    title: string;
    pending: boolean;
    risk: { level: string };
    createdAt: string;
}

export interface DigestCosts {
    period: string;
    since: string;
    currency: string;
    totals: {
        costUsd: number;
        inputTokens: number;
        outputTokens: number;
        jobs: number;
        pricedJobs: number;
        unpricedJobs: number;
    };
    byProject: Array<{
        scope: string;
        costUsd: number;
        jobs: number;
        monthCostUsd: number;
        budget: number | null;
        percent: number | null;
        state: string;
    }>;
}

export interface DigestInput {
    period: DigestPeriod;
    /** The clock; defaults to now. Injected so the output is reproducible in tests. */
    now?: string | number | Date;
    jobs?: readonly DigestJob[];
    costs?: DigestCosts | null;
    decisions?: readonly DigestDecision[];
    /** Size of the source job page, when it is capped (`agentJobs.list` returns at most 100). */
    jobLimit?: number;
}

export interface DigestProject {
    project: string;
    total: number;
    succeeded: number;
    failed: number;
    running: number;
}

export interface DigestFailure {
    kind: string;
    count: number;
    examples: string[];
}

export interface Digest {
    period: DigestPeriod;
    title: string;
    since: string;
    until: string;
    activity: {
        total: number;
        succeeded: number;
        failed: number;
        cancelled: number;
        running: number;
        waiting: number;
        queued: number;
    };
    projects: DigestProject[];
    failures: DigestFailure[];
    cost: (DigestCosts & { topProjects: DigestCosts['byProject'] }) | null;
    decisions: {
        pending: number;
        highRisk: number;
        oldestAt: string | null;
        byType: Array<{ type: string; label: string; count: number }>;
    };
    /** The source list was at its limit, so older jobs may be missing from the window. */
    sourceTruncated: boolean;
}

const RUNNING_STATES = new Set(['SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'VALIDATING', 'PUBLISHING', 'CLEANING_UP']);
const FAILED_STATES = new Set(['FAILED', 'TIMED_OUT']);

/** What a job adds to exactly one activity bucket. */
export type ActivityBucket = 'succeeded' | 'failed' | 'cancelled' | 'running' | 'waiting' | 'queued';

export function activityBucket(state: string): ActivityBucket {
    if (state === 'SUCCEEDED') return 'succeeded';
    if (FAILED_STATES.has(state)) return 'failed';
    if (state === 'CANCELLED') return 'cancelled';
    if (state === 'WAITING_FOR_INPUT') return 'waiting';
    if (state === 'QUEUED') return 'queued';
    if (RUNNING_STATES.has(state)) return 'running';
    // Unknown states are not silently folded into a success bucket.
    return 'running';
}

const DECISION_LABEL: Record<string, string> = {
    repository: 'Repository access',
    capability: 'Agent request',
    person: 'Sign-in',
    environment: 'Environment',
};

const HIGH_RISK = new Set(['high', 'critical']);

const at = (value: string | number | Date): number => {
    const millis = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(millis) ? millis : NaN;
};

const refOf = (job: DigestJob): string => job.sourceRef || job.issueTitle || job.id.slice(0, 8);

export function buildDigest(input: DigestInput): Digest {
    const untilMs = at(input.now ?? Date.now());
    const windowMs = DIGEST_WINDOW_MS[input.period];
    const sinceMs = untilMs - windowMs;
    const since = new Date(sinceMs).toISOString();
    const until = new Date(untilMs).toISOString();

    const jobs = (input.jobs ?? []).filter((job) => {
        const created = at(job.createdAt);
        return Number.isFinite(created) && created >= sinceMs && created <= untilMs;
    });

    const activity = { total: jobs.length, succeeded: 0, failed: 0, cancelled: 0, running: 0, waiting: 0, queued: 0 };
    const projects = new Map<string, DigestProject>();
    const failures = new Map<string, DigestFailure>();

    for (const job of jobs) {
        const bucket = activityBucket(job.state);
        activity[bucket] += 1;

        const project = job.repositoryFullName || '—';
        const row = projects.get(project) ?? { project, total: 0, succeeded: 0, failed: 0, running: 0 };
        row.total += 1;
        if (bucket === 'succeeded') row.succeeded += 1;
        if (bucket === 'failed') row.failed += 1;
        if (bucket === 'running') row.running += 1;
        projects.set(project, row);

        if (bucket === 'failed' || job.failureKind) {
            const kind = job.failureKind || 'unknown';
            const failure = failures.get(kind) ?? { kind, count: 0, examples: [] };
            failure.count += 1;
            if (failure.examples.length < 3) failure.examples.push(refOf(job));
            failures.set(kind, failure);
        }
    }

    const projectRows = [...projects.values()].sort((a, b) => b.total - a.total || a.project.localeCompare(b.project));
    const failureRows = [...failures.values()].sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

    const pending = (input.decisions ?? []).filter((decision) => decision.pending);
    const byType = new Map<string, number>();
    let highRisk = 0;
    let oldest: string | null = null;
    for (const decision of pending) {
        byType.set(decision.type, (byType.get(decision.type) ?? 0) + 1);
        if (HIGH_RISK.has(decision.risk.level)) highRisk += 1;
        if (!oldest || Date.parse(decision.createdAt) < Date.parse(oldest)) oldest = decision.createdAt;
    }

    const cost = input.costs
        ? {
              ...input.costs,
              topProjects: [...input.costs.byProject].sort((a, b) => b.costUsd - a.costUsd || a.scope.localeCompare(b.scope)).slice(0, 5),
          }
        : null;

    return {
        period: input.period,
        title: `${DIGEST_PERIOD_LABEL[input.period]} digest`,
        since,
        until,
        activity,
        projects: projectRows,
        failures: failureRows,
        cost,
        decisions: {
            pending: pending.length,
            highRisk,
            oldestAt: oldest,
            byType: [...byType.entries()]
                .map(([type, count]) => ({ type, label: DECISION_LABEL[type] ?? type, count }))
                .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
        },
        sourceTruncated: Boolean(input.jobLimit && (input.jobs?.length ?? 0) >= input.jobLimit),
    };
}

const money = (value: number, currency: string): string => `${currency} ${value.toFixed(2)}`;

export function digestToMarkdown(digest: Digest): string {
    const lines: string[] = [];
    lines.push(`# ${digest.title} · ${digest.until.slice(0, 10)}`, '');
    lines.push(`Window: ${digest.since} → ${digest.until}`, '');

    lines.push('## Activity', '');
    const a = digest.activity;
    lines.push(`${a.total} job${a.total === 1 ? '' : 's'}: ${a.succeeded} succeeded, ${a.failed} failed, ${a.cancelled} cancelled, ${a.running} running, ${a.waiting} waiting, ${a.queued} queued.`, '');
    if (digest.projects.length) {
        lines.push('| Project | Jobs | Succeeded | Failed | Running |', '| --- | ---: | ---: | ---: | ---: |');
        for (const row of digest.projects) lines.push(`| ${row.project} | ${row.total} | ${row.succeeded} | ${row.failed} | ${row.running} |`);
        lines.push('');
    } else {
        lines.push('No job started in this window.', '');
    }

    lines.push('## Failures', '');
    if (digest.failures.length) {
        for (const failure of digest.failures) {
            const examples = failure.examples.length ? ` (${failure.examples.join(', ')})` : '';
            lines.push(`- ${failure.kind}: ${failure.count}${examples}`);
        }
    } else {
        lines.push('No failure in this window.');
    }
    lines.push('');

    lines.push('## Cost', '');
    if (digest.cost) {
        const cost = digest.cost;
        lines.push(`- ${money(cost.totals.costUsd, cost.currency)} across ${cost.totals.jobs} job${cost.totals.jobs === 1 ? '' : 's'} (costs period: ${cost.period}, since ${cost.since}).`);
        lines.push(`- ${cost.totals.inputTokens.toLocaleString('en-US')} input tokens, ${cost.totals.outputTokens.toLocaleString('en-US')} output tokens.`);
        if (cost.totals.unpricedJobs > 0) lines.push(`- ${cost.totals.unpricedJobs} job${cost.totals.unpricedJobs === 1 ? '' : 's'} had no known price.`);
        for (const project of cost.topProjects) {
            lines.push(`- ${project.scope}: ${money(project.costUsd, cost.currency)} over ${project.jobs} job${project.jobs === 1 ? '' : 's'}${project.budget ? ` (${project.percent ?? 0}% of budget)` : ''}.`);
        }
    } else {
        lines.push('Cost data unavailable.');
    }
    lines.push('');

    lines.push('## Pending decisions', '');
    if (digest.decisions.pending) {
        const parts = digest.decisions.byType.map((entry) => `${entry.count} ${entry.label.toLowerCase()}`);
        lines.push(`- ${digest.decisions.pending} pending: ${parts.join(', ')}.`);
        if (digest.decisions.highRisk) lines.push(`- ${digest.decisions.highRisk} high or critical risk.`);
        if (digest.decisions.oldestAt) lines.push(`- Oldest since ${digest.decisions.oldestAt}.`);
    } else {
        lines.push('Nothing pending.');
    }
    lines.push('');

    if (digest.sourceTruncated) {
        lines.push('> Built from the newest jobs page (100 max); older jobs in the window may be missing.', '');
    }
    lines.push('> On-demand summary. No notifications are sent and no decisions are taken from here.', '');

    return lines.join('\n');
}
