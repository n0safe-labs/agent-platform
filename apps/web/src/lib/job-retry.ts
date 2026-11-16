/**
 * Retry scheduling: retry now, at a chosen time, or after the same 20s→5min backoff the scheduler uses. A schedule is
 * kept in this browser; the page sends the retry when it becomes due (or sooner if the person asks).
 */

export type RetrySchedule = {
    jobId: string;
    /** When the retry should be sent, ISO. */
    at: string;
    mode: 'time' | 'backoff';
    /** The attempt the backoff was computed for, for an honest label. */
    attempt: number;
    note: string;
    createdAt: string;
};

export type RetryStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const RETRY_KEY = 'ap-job-retry-schedules';
export const RETRY_BASE_MS = 20_000;
export const RETRY_MAX_MS = 5 * 60_000;
const MAX_SCHEDULES = 50;
const MAX_AHEAD_MS = 90 * 24 * 60 * 60_000;
const MIN_AHEAD_MS = 5_000;

const defaultStorage = (): RetryStorage | null => {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
};

/** The scheduler's backoff: 20s, 40s, 80s… capped at five minutes. Attempt 0 counts as the first wait. */
export function backoffMs(attempt: number): number {
    const step = Number.isFinite(attempt) ? Math.max(0, Math.trunc(attempt)) : 0;
    return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(step, 8));
}

export const retryAtForAttempt = (now: number, attempt: number): string => new Date(now + backoffMs(attempt)).toISOString();

const timeOf = (value: unknown): number | null => {
    if (typeof value !== 'string' || !value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};

/** A chosen time (the `datetime-local` value or an ISO string) as ISO, or the reason it is not usable. */
export function parseScheduleTime(value: string, now = Date.now()): { at: string } | { error: string } {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return { error: 'Choose a valid date and time.' };
    if (parsed < now + MIN_AHEAD_MS) return { error: 'Choose a time at least a few seconds from now.' };
    if (parsed > now + MAX_AHEAD_MS) return { error: 'Choose a time within the next 90 days.' };
    return { at: new Date(parsed).toISOString() };
}

function normalize(value: unknown): RetrySchedule | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const jobId = typeof entry.jobId === 'string' ? entry.jobId.slice(0, 100) : '';
    const at = timeOf(entry.at);
    if (!jobId || at === null) return null;
    return {
        jobId,
        at: new Date(at).toISOString(),
        mode: entry.mode === 'backoff' ? 'backoff' : 'time',
        attempt: typeof entry.attempt === 'number' && Number.isFinite(entry.attempt) ? Math.max(0, Math.trunc(entry.attempt)) : 0,
        note: typeof entry.note === 'string' ? entry.note.slice(0, 2000) : '',
        createdAt: typeof entry.createdAt === 'string' && Number.isFinite(Date.parse(entry.createdAt)) ? entry.createdAt : new Date(at).toISOString(),
    };
}

export function readRetrySchedules(storage: RetryStorage | null = defaultStorage()): RetrySchedule[] {
    if (!storage) return [];
    try {
        const parsed: unknown = JSON.parse(storage.getItem(RETRY_KEY) ?? '[]');
        if (!Array.isArray(parsed)) return [];
        return parsed.map(normalize).filter((entry): entry is RetrySchedule => entry !== null).slice(0, MAX_SCHEDULES);
    } catch {
        return [];
    }
}

export function writeRetrySchedules(list: readonly RetrySchedule[], storage: RetryStorage | null = defaultStorage()): RetrySchedule[] {
    const next = list.slice(0, MAX_SCHEDULES);
    try {
        storage?.setItem(RETRY_KEY, JSON.stringify(next));
    } catch {
        // The schedule stays on screen; only remembering it failed.
    }
    return next;
}

/** One schedule per job: a new choice replaces the previous one. */
export function scheduleRetry(list: readonly RetrySchedule[], schedule: RetrySchedule): RetrySchedule[] {
    return [schedule, ...list.filter((entry) => entry.jobId !== schedule.jobId)];
}

export const cancelScheduledRetry = (list: readonly RetrySchedule[], jobId: string): RetrySchedule[] => list.filter((entry) => entry.jobId !== jobId);

export const scheduleFor = (list: readonly RetrySchedule[], jobId: string): RetrySchedule | null => list.find((entry) => entry.jobId === jobId) ?? null;

export const dueRetries = (list: readonly RetrySchedule[], now = Date.now()): RetrySchedule[] => list.filter((entry) => (timeOf(entry.at) ?? Number.POSITIVE_INFINITY) <= now);

/** The next attempt already recorded by the server wins over a backoff suggestion; otherwise the attempt count sets it. */
export function plannedRetryAt(job: { attempts: number; nextAttemptAt?: string | null }, now = Date.now()): { at: string; source: 'server' | 'backoff' } {
    const server = timeOf(job.nextAttemptAt);
    if (server !== null && server > now) return { at: new Date(server).toISOString(), source: 'server' };
    return { at: retryAtForAttempt(now, job.attempts), source: 'backoff' };
}
