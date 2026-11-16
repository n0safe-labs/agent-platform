import type { RetentionKind } from '@agent-platform/api-contracts/modules/retention';

/**
 * Pure retention rules: which rows are old enough, which are protected, and the bounds an operator may set. The
 * repository turns these into queries; keeping them here makes the protections testable without a database.
 */

/** Terminal states only: a queued, starting or running job is never a retention candidate, however old. */
export const TERMINAL_JOB_STATES = ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'] as const;
/** Failures are kept longer than successes: their evidence is what a later investigation needs. */
export const FAILURE_JOB_STATES = ['FAILED', 'TIMED_OUT'] as const;
export const FAILURE_GRACE_DAYS = 30;

/** Rows/files one cleanup pass removes per kind; the next pass takes the next batch. */
export const RETENTION_BATCH_SIZE = 250;

export interface RetentionKindDefaults {
    label: string;
    description: string;
    days: number;
    minKeep: number;
    minDays: number;
    maxDays: number;
    maxMinKeep: number;
    /** A hard lower bound the runner never configures below (audit keeps longer than the typed value). */
    floorDays: number;
}

export const RETENTION_DEFAULTS: Record<RetentionKind, RetentionKindDefaults> = {
    job_events: {
        label: 'Job events',
        description: 'The lifecycle log of finished jobs (tool calls, progress, failures).',
        days: 30,
        minKeep: 500,
        minDays: 1,
        maxDays: 3650,
        maxMinKeep: 100_000,
        floorDays: 0,
    },
    finished_jobs: {
        label: 'Finished jobs',
        description: 'Jobs in a terminal state. Failed and timed-out jobs are kept 30 days longer.',
        days: 90,
        minKeep: 50,
        minDays: 7,
        maxDays: 3650,
        maxMinKeep: 10_000,
        floorDays: 0,
    },
    artifacts: {
        label: 'Artifacts',
        description: 'Captured text artifacts on disk for finished jobs (test reports, logs, coverage).',
        days: 30,
        minKeep: 0,
        minDays: 1,
        maxDays: 3650,
        maxMinKeep: 10_000,
        floorDays: 0,
    },
    audit: {
        label: 'Audit trail',
        description: 'Recorded setting and policy changes. Never pruned below the 90-day floor.',
        days: 365,
        minKeep: 200,
        minDays: 1,
        maxDays: 3650,
        maxMinKeep: 100_000,
        floorDays: 90,
    },
    notifications: {
        label: 'Notifications',
        description: 'Decided approval requests behind activity digests. Pending approvals are never removed.',
        days: 30,
        minKeep: 100,
        minDays: 1,
        maxDays: 3650,
        maxMinKeep: 10_000,
        floorDays: 0,
    },
};

export const RETENTION_KIND_ORDER = Object.keys(RETENTION_DEFAULTS) as RetentionKind[];

export interface RetentionPolicy {
    days: number;
    minKeep: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function isTerminalJobState(state: string): boolean {
    return (TERMINAL_JOB_STATES as readonly string[]).includes(state);
}

export function isFailureJobState(state: string): boolean {
    return (FAILURE_JOB_STATES as readonly string[]).includes(state);
}

/** A failure's cutoff sits `FAILURE_GRACE_DAYS` further back, so it survives a longer window. */
export function jobRetentionCutoff(state: string, days: number, now: Date): Date {
    const grace = isFailureJobState(state) ? FAILURE_GRACE_DAYS : 0;
    return new Date(now.getTime() - (days + grace) * DAY_MS);
}

/** The cutoff for a kind, after the kind's hard floor (audit cannot be pruned inside 90 days). */
export function retentionCutoff(kind: RetentionKind, days: number, now: Date): Date {
    return new Date(now.getTime() - Math.max(days, RETENTION_DEFAULTS[kind].floorDays) * DAY_MS);
}

/** Whether one finished job is old enough; an active job never is. */
export function jobIsDueForDeletion(job: { state: string; finishedAt: Date | null; createdAt: Date }, days: number, now: Date): boolean {
    if (!isTerminalJobState(job.state)) return false;
    const ended = job.finishedAt ?? job.createdAt;
    return ended.getTime() < jobRetentionCutoff(job.state, days, now).getTime();
}

export interface PolicyCheck {
    ok: boolean;
    days: number;
    minKeep: number;
    message: string | null;
}

/** Validate what an administrator typed against the kind's bounds; never silently widens the audit floor. */
export function validatePolicy(kind: RetentionKind, days: unknown, minKeep: unknown): PolicyCheck {
    const defaults = RETENTION_DEFAULTS[kind];
    if (!Number.isInteger(days) || (days as number) < defaults.minDays || (days as number) > defaults.maxDays) {
        return { ok: false, days: defaults.days, minKeep: defaults.minKeep, message: `${defaults.label}: days must be a whole number between ${defaults.minDays} and ${defaults.maxDays}` };
    }
    if (!Number.isInteger(minKeep) || (minKeep as number) < 0 || (minKeep as number) > defaults.maxMinKeep) {
        return { ok: false, days: defaults.days, minKeep: defaults.minKeep, message: `${defaults.label}: min-keep must be a whole number between 0 and ${defaults.maxMinKeep}` };
    }
    const effectiveDays = Math.max(days as number, defaults.floorDays);
    return { ok: true, days: effectiveDays, minKeep: minKeep as number, message: effectiveDays > (days as number) ? `${defaults.label}: raised to the ${defaults.floorDays}-day floor` : null };
}

/** How many of the older rows may go: the newest `minKeep` rows overall are protected. */
export function eligibleCounts(olderCount: number, newerCount: number, minKeep: number): { protectedByMinKeep: number; deletable: number } {
    const protectedByMinKeep = Math.min(olderCount, Math.max(0, minKeep - newerCount));
    return { protectedByMinKeep, deletable: Math.max(0, olderCount - protectedByMinKeep) };
}

/** The oldest-first candidates one pass may remove, bounded by the batch and the min-keep protection. */
export function takeDeletable<T>(rowsOldestFirst: T[], counts: { protectedByMinKeep: number; deletable: number }, batchSize = RETENTION_BATCH_SIZE): T[] {
    return rowsOldestFirst.slice(0, Math.min(batchSize, counts.deletable));
}
