import { describe, expect, it } from 'vitest';
import { aggregateJobs, batchCsv } from './job-batch';
import type { JobListRow } from './job-list';

const row = (overrides: Partial<JobListRow> & Pick<JobListRow, 'id'>): JobListRow => ({
    state: 'SUCCEEDED',
    role: 'issue_solver',
    repositoryFullName: 'acme/shop',
    sourceRef: 'acme/shop#7',
    issueTitle: 'Checkout crashes',
    agentProvider: 'anthropic',
    agentModel: 'claude',
    createdAt: '2026-01-02T03:04:05.000Z',
    durationMs: 60_000,
    failureKind: null,
    ...overrides,
});

describe('batch aggregate', () => {
    const rows = [
        row({ id: 'a', state: 'SUCCEEDED', durationMs: 1_000 }),
        row({ id: 'b', state: 'FAILED', durationMs: 3_000, failureKind: 'timeout' }),
        row({ id: 'c', state: 'FAILED', durationMs: 5_000, failureKind: 'timeout' }),
        row({ id: 'd', state: 'RUNNING', durationMs: null }),
    ];

    it('counts success over finished jobs and averages the durations that exist', () => {
        const aggregate = aggregateJobs(rows);
        expect(aggregate).toMatchObject({ total: 4, finished: 3, succeeded: 1, failed: 2, running: 1 });
        expect(aggregate.successRate).toBeCloseTo(1 / 3);
        expect(aggregate.averageDurationMs).toBe(3_000);
        expect(aggregate.medianDurationMs).toBe(3_000);
    });

    it('sums only priced costs and ranks the shared failures', () => {
        const aggregate = aggregateJobs(rows, { a: 0.25, b: 1.5, c: null });
        expect(aggregate.totalCostUsd).toBe(1.75);
        expect(aggregate.pricedJobs).toBe(2);
        expect(aggregate.unpricedJobs).toBe(2);
        expect(aggregate.commonFailures).toEqual([{ key: 'timeout', label: 'Timed out', count: 2 }]);
    });

    it('handles an empty or unfinished selection without dividing by zero', () => {
        expect(aggregateJobs([]).successRate).toBe(0);
        expect(aggregateJobs([]).averageDurationMs).toBeNull();
        expect(aggregateJobs([row({ id: 'e', state: 'QUEUED', durationMs: null })]).successRate).toBe(0);
    });
});

describe('batch CSV', () => {
    it('writes one row per job with cost and a link, defusing formulas', () => {
        const csv = batchCsv([row({ id: 'a', issueTitle: '=cmd|calc' })], { a: 0.5 }, 'https://example.test');
        const [header, line] = csv.split('\n');
        expect(header).toBe('id,state,repository,issue,title,role,duration_ms,failure_kind,cost_usd,link');
        expect(line).toContain("'=cmd|calc");
        expect(line).toContain(',0.5,https://example.test/jobs/a');
    });
});
