import { describe, expect, it } from 'vitest';
import { admissionBlockers, buildQueue, medianDurationMs, orderQueued, projectKey, type QueueJob } from './job-queue';

const now = Date.parse('2026-01-01T12:00:00.000Z');

const job = (id: string, overrides: Partial<QueueJob> = {}): QueueJob => ({
    id,
    state: 'QUEUED',
    priority: 0,
    paused: false,
    attempts: 0,
    maxAttempts: 3,
    createdAt: '2026-01-01T10:00:00.000Z',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    repositoryFullName: 'acme/app',
    issueTitle: id,
    sourceRef: `acme/app#${id}`,
    ...overrides,
});

describe('queue order', () => {
    it('keeps priority strict but shares equal turns between projects', () => {
        const ordered = orderQueued([
            job('a1', { priority: 5 }),
            job('a2', { priority: 5 }),
            job('b1', { priority: 5, sourceScope: 'acme/other' }),
            job('b2', { priority: 5, sourceScope: 'acme/other' }),
            job('c1', { priority: 0 }),
        ]);
        expect(ordered.map((row) => row.id)).toEqual(['a1', 'b1', 'a2', 'b2', 'c1']);
        expect(projectKey(ordered[1]!)).toBe('github:acme/other');
    });

    it('is independent of input order and puts the oldest first inside a project', () => {
        const older = job('old', { createdAt: '2026-01-01T08:00:00.000Z' });
        const newer = job('new', { createdAt: '2026-01-01T09:00:00.000Z' });
        expect(orderQueued([newer, older]).map((row) => row.id)).toEqual(['old', 'new']);
        expect(orderQueued([newer, older]).map((row) => row.id)).toEqual(orderQueued([older, newer]).map((row) => row.id));
    });
});

describe('queue blockers', () => {
    it('names a hold, a scheduled retry and exhausted attempts', () => {
        expect(admissionBlockers(job('a', { paused: true }), now).map((entry) => entry.code)).toEqual(['paused']);
        expect(admissionBlockers(job('a', { nextAttemptAt: '2026-01-01T12:05:00.000Z' }), now).map((entry) => entry.code)).toEqual(['retry-scheduled']);
        expect(admissionBlockers(job('a', { attempts: 3, maxAttempts: 3 }), now).map((entry) => entry.code)).toEqual(['attempts-exhausted']);
        expect(admissionBlockers(job('a'), now)).toEqual([]);
    });

    it('respects a retry scheduled in this browser', () => {
        const blockers = admissionBlockers(job('a'), now, '2026-01-01T12:10:00.000Z');
        expect(blockers.map((blocker) => blocker.code)).toEqual(['retry-scheduled']);
        expect(blockers[0]?.label).toMatch(/^Next attempt /);
    });
});

describe('wait estimate', () => {
    it('uses the observed median duration over the running slots', () => {
        expect(medianDurationMs([{ durationMs: 1000 }, { durationMs: 3000 }, { durationMs: 2000 }, { durationMs: null }])).toBe(2000);
        // Two slots, one minute per run: the third job waits one run, the fifth two.
        const queue = buildQueue([job('a'), job('b'), job('c'), job('d'), job('e')], { now, activeCount: 2, medianDurationMs: 60_000 });
        expect(queue.map((entry) => entry.position)).toEqual([1, 2, 3, 4, 5]);
        expect(queue.map((entry) => entry.estimatedWaitMs)).toEqual([60_000, 60_000, 120_000, 120_000, 180_000]);
        expect(queue[0]?.estimatedStartAt).toBe(new Date(now + 60_000).toISOString());
    });

    it('uses the server place when the list endpoint computed one', () => {
        const place = {
            position: 7,
            blockers: [{ code: 'quota' as const, label: 'project "github:acme/app" is at its concurrency limit (1/1)' }],
            nextAttemptAt: null,
            estimatedWaitMs: 700_000,
            estimatedStartAt: '2026-01-01T12:11:40.000Z',
        };
        const [entry] = buildQueue([job('a', { queue: place })], { now, activeCount: 2, medianDurationMs: 60_000 });
        expect(entry).toMatchObject({ position: 7, estimatedWaitMs: 700_000, estimatedStartAt: place.estimatedStartAt, source: 'server' });
        expect(entry?.blockers.map((blocker) => blocker.code)).toEqual(['quota']);
    });

    it('marks the browser derivation when no server place is present', () => {
        const [entry] = buildQueue([job('a')], { now, medianDurationMs: 60_000 });
        expect(entry?.source).toBe('derived');
        expect(entry?.position).toBe(1);
    });

    it('never promises a start before a scheduled retry or while a person holds the job', () => {
        const retryAt = '2026-01-01T12:30:00.000Z';
        const [scheduled] = buildQueue([job('a', { nextAttemptAt: retryAt })], { now, medianDurationMs: 10_000 });
        expect(scheduled?.estimatedStartAt).toBe(retryAt);
        const [held] = buildQueue([job('a', { paused: true })], { now, medianDurationMs: 10_000 });
        expect(held?.estimatedWaitMs).toBeNull();
        expect(held?.estimatedStartAt).toBeNull();
    });

    it('leaves the estimate unknown without an observed duration', () => {
        const [entry] = buildQueue([job('a')], { now });
        expect(entry?.estimatedWaitMs).toBeNull();
    });
});
