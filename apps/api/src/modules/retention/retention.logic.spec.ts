import { describe, expect, it } from 'vitest';
import {
    FAILURE_GRACE_DAYS,
    RETENTION_DEFAULTS,
    eligibleCounts,
    isFailureJobState,
    isTerminalJobState,
    jobIsDueForDeletion,
    jobRetentionCutoff,
    retentionCutoff,
    takeDeletable,
    validatePolicy,
} from './retention.logic';

const NOW = new Date('2026-11-16T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
const job = (over: Partial<{ state: string; finishedAt: Date | null; createdAt: Date }> = {}) => ({
    state: 'SUCCEEDED',
    finishedAt: daysAgo(100),
    createdAt: daysAgo(101),
    ...over,
});

describe('job selection', () => {
    it('never selects an active job, however old', () => {
        for (const state of ['QUEUED', 'SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING', 'CLEANING_UP']) {
            expect(isTerminalJobState(state)).toBe(false);
            expect(jobIsDueForDeletion(job({ state, finishedAt: daysAgo(4000) }), 1, NOW)).toBe(false);
        }
    });

    it('selects a terminal job only once it is past the window', () => {
        expect(jobIsDueForDeletion(job({ finishedAt: daysAgo(91) }), 90, NOW)).toBe(true);
        expect(jobIsDueForDeletion(job({ finishedAt: daysAgo(89) }), 90, NOW)).toBe(false);
        expect(jobIsDueForDeletion(job({ state: 'CANCELLED', finishedAt: daysAgo(91) }), 90, NOW)).toBe(true);
    });

    it('falls back to createdAt when a terminal job has no finishedAt', () => {
        expect(jobIsDueForDeletion(job({ finishedAt: null, createdAt: daysAgo(91) }), 90, NOW)).toBe(true);
        expect(jobIsDueForDeletion(job({ finishedAt: null, createdAt: daysAgo(10) }), 90, NOW)).toBe(false);
    });

    it('keeps failed and timed-out jobs for their own longer window', () => {
        for (const state of ['FAILED', 'TIMED_OUT']) {
            expect(isFailureJobState(state)).toBe(true);
            const grace = FAILURE_GRACE_DAYS;
            expect(jobRetentionCutoff(state, 90, NOW).getTime()).toBe(daysAgo(90 + grace).getTime());
            expect(jobIsDueForDeletion(job({ state, finishedAt: daysAgo(90) }), 90, NOW)).toBe(false);
            expect(jobIsDueForDeletion(job({ state, finishedAt: daysAgo(90 + grace + 1) }), 90, NOW)).toBe(true);
        }
        expect(isFailureJobState('SUCCEEDED')).toBe(false);
        expect(jobIsDueForDeletion(job({ state: 'SUCCEEDED', finishedAt: daysAgo(91) }), 90, NOW)).toBe(true);
    });
});

describe('cutoffs', () => {
    it('honours the configured days', () => {
        expect(retentionCutoff('job_events', 30, NOW).getTime()).toBe(daysAgo(30).getTime());
        expect(retentionCutoff('notifications', 7, NOW).getTime()).toBe(daysAgo(7).getTime());
    });

    it('never prunes audit inside its floor, whatever the policy says', () => {
        const floor = RETENTION_DEFAULTS.audit.floorDays;
        expect(retentionCutoff('audit', 5, NOW).getTime()).toBe(daysAgo(floor).getTime());
        expect(retentionCutoff('audit', 400, NOW).getTime()).toBe(daysAgo(400).getTime());
    });
});

describe('min-keep protection', () => {
    it('protects the newest rows overall, not just the newest old ones', () => {
        expect(eligibleCounts(50, 0, 100)).toEqual({ protectedByMinKeep: 50, deletable: 0 });
        expect(eligibleCounts(50, 90, 100)).toEqual({ protectedByMinKeep: 10, deletable: 40 });
        expect(eligibleCounts(50, 200, 100)).toEqual({ protectedByMinKeep: 0, deletable: 50 });
        expect(eligibleCounts(0, 0, 100)).toEqual({ protectedByMinKeep: 0, deletable: 0 });
    });

    it('takes only the oldest rows a batch and the protection allow', () => {
        const rows = Array.from({ length: 60 }, (_, index) => index);
        expect(takeDeletable(rows, eligibleCounts(60, 0, 10), 25)).toEqual(rows.slice(0, 25));
        expect(takeDeletable(rows, eligibleCounts(60, 0, 55), 25)).toEqual(rows.slice(0, 5));
        expect(takeDeletable(rows, eligibleCounts(60, 0, 60), 25)).toEqual([]);
    });
});

describe('policy validation', () => {
    it('rejects values outside the kind bounds', () => {
        expect(validatePolicy('job_events', 0, 500).ok).toBe(false);
        expect(validatePolicy('finished_jobs', 5, 50).ok).toBe(false);
        expect(validatePolicy('audit', 365, -1).ok).toBe(false);
        expect(validatePolicy('artifacts', 30, 1_000_000).ok).toBe(false);
        expect(validatePolicy('job_events', 30, 200)).toMatchObject({ ok: true, days: 30, minKeep: 200 });
    });

    it('raises a value below the audit floor and says so', () => {
        const checked = validatePolicy('audit', 10, 200);
        expect(checked).toMatchObject({ ok: true, days: RETENTION_DEFAULTS.audit.floorDays, minKeep: 200 });
        expect(checked.message).toContain('floor');
    });
});
