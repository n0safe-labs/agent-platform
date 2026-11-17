/**
 * Queue console math: the claim order the scheduler uses, why a queued job cannot start yet, and a rough wait estimate.
 * Pure — the page supplies the rows, the clock and the observed durations.
 */

export type QueueJob = {
    id: string;
    state: string;
    priority?: number | null;
    paused?: boolean | null;
    attempts: number;
    maxAttempts: number;
    createdAt: string;
    nextAttemptAt?: string | null;
    sourcePlugin?: string | null;
    sourceScope?: string | null;
    repositoryFullName: string;
    issueTitle?: string | null;
    sourceRef: string;
    /** The server's own place, when the list endpoint computed one. */
    queue?: ServerQueuePlace | null;
};

export type QueueBlocker = {
    code: 'paused' | 'retry-scheduled' | 'attempts-exhausted' | 'admission' | 'quota';
    label: string;
};

/** One queued job as the scheduler describes it. Position and wait are estimates; the queue changes between reads. */
export type ServerQueuePlace = {
    position: number;
    blockers: QueueBlocker[];
    nextAttemptAt: string | null;
    estimatedWaitMs: number | null;
    estimatedStartAt: string | null;
};

export type QueueEntry = {
    job: QueueJob;
    /** 1-based place in the claim order. */
    position: number;
    blockers: QueueBlocker[];
    /** The earliest the scheduler could claim it: now, or its next attempt. */
    readyAt: number;
    /** Null when no duration has been observed yet. */
    estimatedWaitMs: number | null;
    estimatedStartAt: string | null;
    /** server: the API computed it; derived: this module's fallback (no server place was provided). */
    source: 'server' | 'derived';
};

export const projectKey = (job: Pick<QueueJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): string =>
    `${job.sourcePlugin ?? 'github'}:${job.sourceScope ?? job.repositoryFullName}`;

const timeOf = (value: string | null | undefined): number | null => {
    if (!value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const priorityOf = (job: Pick<QueueJob, 'priority'>): number => (typeof job.priority === 'number' && Number.isFinite(job.priority) ? job.priority : 0);

/**
 * The same shape as the API's claim order: projects take turns (so one busy repository cannot starve another) and job
 * priority is strict across that order. Ties fall back to the oldest job.
 */
export function orderQueued<T extends QueueJob>(jobs: readonly T[]): T[] {
    const projects = new Map<string, T[]>();
    for (const job of jobs) {
        const list = projects.get(projectKey(job)) ?? [];
        list.push(job);
        projects.set(projectKey(job), list);
    }
    const queues = [...projects.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([project, list]) => ({
            project,
            jobs: [...list].sort((a, b) => priorityOf(b) - priorityOf(a) || (timeOf(a.createdAt) ?? 0) - (timeOf(b.createdAt) ?? 0) || a.id.localeCompare(b.id)),
        }));

    const claims: Array<{ job: T; order: number }> = [];
    while (queues.some((queue) => queue.jobs.length)) {
        for (const queue of queues) {
            const job = queue.jobs.shift();
            if (job) claims.push({ job, order: claims.length });
        }
    }
    return claims.sort((a, b) => priorityOf(b.job) - priorityOf(a.job) || a.order - b.order).map((claim) => claim.job);
}

/** Everything known to keep this job from being claimed right now. */
export function admissionBlockers(job: Pick<QueueJob, 'paused' | 'attempts' | 'maxAttempts' | 'nextAttemptAt'>, now = Date.now(), localRetryAt?: string | null): QueueBlocker[] {
    const blockers: QueueBlocker[] = [];
    if (job.paused === true) blockers.push({ code: 'paused', label: 'On hold by a person' });
    const next = timeOf(job.nextAttemptAt) ?? timeOf(localRetryAt);
    if (next !== null && next > now) blockers.push({ code: 'retry-scheduled', label: `Next attempt ${new Date(next).toLocaleTimeString()}` });
    if (job.maxAttempts > 0 && job.attempts >= job.maxAttempts) blockers.push({ code: 'attempts-exhausted', label: `Used all ${job.maxAttempts} attempts` });
    return blockers;
}

/** Median duration of the recent jobs that finished, or null when none is known. */
export function medianDurationMs(jobs: ReadonlyArray<{ durationMs?: number | null }>): number | null {
    const durations = jobs.flatMap((job) => (typeof job.durationMs === 'number' && job.durationMs > 0 ? [job.durationMs] : [])).sort((a, b) => a - b);
    if (!durations.length) return null;
    const middle = Math.floor(durations.length / 2);
    return durations.length % 2 ? durations[middle]! : Math.round((durations[middle - 1]! + durations[middle]!) / 2);
}

export type QueueOptions = {
    now?: number;
    /** Jobs already running, used as the number of slots the queue drains through. */
    activeCount?: number;
    /** Observed run time; the wait is a multiple of it. */
    medianDurationMs?: number | null;
    /** Retry times stored in this browser, by job id. */
    scheduledRetries?: Readonly<Record<string, string | undefined>>;
};

/**
 * The queue in claim order with positions, blockers and a wait estimate. When the server supplied a place for a job,
 * that is used as-is (it knows the real counts); otherwise the fallback is slots × observed duration. Either way the
 * number is an estimate, and unknown durations, or a job a person is holding, mean no estimate rather than a made-up one.
 */
export function buildQueue<T extends QueueJob>(jobs: readonly T[], options: QueueOptions = {}): QueueEntry[] {
    const now = options.now ?? Date.now();
    const slots = Math.max(1, Math.trunc(options.activeCount ?? 1));
    const duration = typeof options.medianDurationMs === 'number' && options.medianDurationMs > 0 ? options.medianDurationMs : null;
    return orderQueued(jobs).map((job, index) => {
        if (job.queue) {
            const place = job.queue;
            const next = timeOf(place.nextAttemptAt);
            return {
                job,
                position: Number.isInteger(place.position) && place.position > 0 ? place.position : index + 1,
                blockers: place.blockers,
                readyAt: Math.max(now, next ?? now),
                estimatedWaitMs: place.estimatedWaitMs,
                estimatedStartAt: place.estimatedStartAt,
                source: 'server' as const,
            };
        }
        const position = index + 1;
        const blockers = admissionBlockers(job, now, options.scheduledRetries?.[job.id]);
        const retryAt = timeOf(job.nextAttemptAt) ?? timeOf(options.scheduledRetries?.[job.id]);
        const readyAt = Math.max(now, retryAt ?? now);
        const blocked = blockers.some((blocker) => blocker.code === 'paused' || blocker.code === 'attempts-exhausted');
        const waitMs = duration === null || blocked ? null : Math.ceil(position / slots) * duration;
        const startAt = waitMs === null ? (retryAt !== null && retryAt > now ? new Date(retryAt).toISOString() : null) : new Date(Math.max(now + waitMs, readyAt)).toISOString();
        return { job, position, blockers, readyAt, estimatedWaitMs: waitMs, estimatedStartAt: startAt, source: 'derived' as const };
    });
}
