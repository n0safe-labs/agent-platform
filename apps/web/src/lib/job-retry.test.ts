import { describe, expect, it } from 'vitest';
import {
    backoffMs,
    cancelScheduledRetry,
    dueRetries,
    parseScheduleTime,
    plannedRetryAt,
    readRetrySchedules,
    retryAtForAttempt,
    scheduleFor,
    scheduleRetry,
    writeRetrySchedules,
    type RetryStorage,
} from './job-retry';

const store = (): RetryStorage & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

const now = Date.parse('2026-01-01T12:00:00.000Z');

const schedule = (jobId: string, at: string, mode: 'time' | 'backoff' = 'time') => ({
    jobId,
    at,
    mode,
    attempt: 2,
    note: '',
    createdAt: new Date(now).toISOString(),
});

describe('backoff', () => {
    it('doubles from 20 seconds and caps at five minutes', () => {
        expect([0, 1, 2, 3].map(backoffMs)).toEqual([20_000, 40_000, 80_000, 160_000]);
        expect(backoffMs(20)).toBe(5 * 60_000);
        expect(backoffMs(-2)).toBe(20_000);
        expect(retryAtForAttempt(now, 1)).toBe('2026-01-01T12:00:40.000Z');
    });

    it('prefers the server next attempt, then falls back to the attempt count', () => {
        expect(plannedRetryAt({ attempts: 1, nextAttemptAt: '2026-01-01T12:02:00.000Z' }, now)).toEqual({ at: '2026-01-01T12:02:00.000Z', source: 'server' });
        expect(plannedRetryAt({ attempts: 2 }, now)).toEqual({ at: '2026-01-01T12:01:20.000Z', source: 'backoff' });
    });
});

describe('chosen retry time', () => {
    it('accepts a near future time and refuses the past or far future', () => {
        expect(parseScheduleTime('2026-01-01T12:30:00.000Z', now)).toEqual({ at: '2026-01-01T12:30:00.000Z' });
        expect(parseScheduleTime('2026-01-01T11:00:00.000Z', now)).toEqual({ error: expect.stringContaining('from now') });
        expect(parseScheduleTime('2026-06-01T12:00:00.000Z', now)).toEqual({ error: expect.stringContaining('90 days') });
        expect(parseScheduleTime('not a date', now)).toEqual({ error: expect.stringContaining('valid') });
    });
});

describe('stored schedules', () => {
    it('keeps one schedule per job and finds what is due', () => {
        const storage = store();
        let list = writeRetrySchedules([], storage);
        list = scheduleRetry(list, schedule('a', '2026-01-01T12:05:00.000Z'));
        list = scheduleRetry(list, schedule('a', '2026-01-01T12:06:00.000Z'));
        list = scheduleRetry(list, schedule('b', '2026-01-01T12:01:00.000Z'));
        writeRetrySchedules(list, storage);
        expect(readRetrySchedules(storage).map((entry) => `${entry.jobId}@${entry.at}`)).toEqual(['b@2026-01-01T12:01:00.000Z', 'a@2026-01-01T12:06:00.000Z']);
        expect(dueRetries(readRetrySchedules(storage), Date.parse('2026-01-01T12:02:00.000Z')).map((entry) => entry.jobId)).toEqual(['b']);
        expect(scheduleFor(readRetrySchedules(storage), 'a')?.at).toBe('2026-01-01T12:06:00.000Z');
        expect(cancelScheduledRetry(readRetrySchedules(storage), 'a').map((entry) => entry.jobId)).toEqual(['b']);
    });

    it('drops corrupt rows', () => {
        const storage = store();
        storage.setItem('ap-job-retry-schedules', JSON.stringify([{ jobId: '', at: 'x' }, { jobId: 'ok', at: '2026-01-01T12:00:00.000Z' }]));
        expect(readRetrySchedules(storage).map((entry) => entry.jobId)).toEqual(['ok']);
    });
});
