import { describe, expect, it } from 'vitest';
import { bulkCancelTargets, bulkRetryTargets, cancelEligible, childrenOf, failureBundle, retryEligible, siblingsOf, type BulkJob } from './job-bulk';

const job = (overrides: Partial<BulkJob> = {}): BulkJob => ({
    id: 'job-1',
    state: 'FAILED',
    sourceRef: 'acme/shop#7',
    repositoryFullName: 'acme/shop',
    issueTitle: 'Checkout crashes',
    failureKind: 'build_failed',
    failureMessage: 'Tests failed: 2',
    ...overrides,
});

describe('bulk action eligibility', () => {
    it('retries only finished jobs and cancels only unfinished ones', () => {
        expect(retryEligible({ state: 'FAILED' })).toBe(true);
        expect(retryEligible({ state: 'RUNNING' })).toBe(false);
        expect(cancelEligible({ state: 'QUEUED' })).toBe(true);
        expect(cancelEligible({ state: 'SUCCEEDED' })).toBe(false);
        expect(bulkRetryTargets([job(), job({ id: 'job-2', state: 'RUNNING' })]).map((row) => row.id)).toEqual(['job-1']);
        expect(bulkCancelTargets([job(), job({ id: 'job-2', state: 'RUNNING' })]).map((row) => row.id)).toEqual(['job-2']);
    });

    it('finds siblings by parent for sub-agents and by source ref otherwise', () => {
        const sub = job({ id: 'sub-1', parentJobId: 'parent', sourceRef: 'acme/shop#7-sub-1' });
        const rows = [sub, job({ id: 'sub-2', parentJobId: 'parent', sourceRef: 'acme/shop#7-sub-2' }), job({ id: 'sub-3', parentJobId: 'other', sourceRef: 'acme/shop#7-sub-3' }), job({ id: 'root-1', parentJobId: null })];
        expect(siblingsOf(sub, rows).map((row) => row.id)).toEqual(['sub-2']);
        expect(siblingsOf(job({ id: 'root-1' }), rows).map((row) => row.id)).toEqual([]);
        expect(childrenOf('parent', rows).map((row) => row.id)).toEqual(['sub-1', 'sub-2']);
    });
});

describe('failure bundle', () => {
    it('carries the failure, the last errors and every link', () => {
        const text = failureBundle(
            job(),
            [{ name: 'run_command', message: 'exit 1\nstack trace' }],
            { jobUrl: 'https://dash.test/jobs/job-1', issueUrl: 'https://example.test/7', pullRequestUrl: 'https://example.test/pr/1', parentUrl: 'https://dash.test/jobs/parent', childUrls: ['https://dash.test/jobs/kid'] },
        );
        expect(text).toContain('Job: Checkout crashes (acme/shop#7)');
        expect(text).toContain('State: FAILED · build_failed');
        expect(text).toContain('Failure: Tests failed: 2');
        expect(text).toContain('- run_command: exit 1 stack trace');
        expect(text).toContain('- job: https://dash.test/jobs/job-1');
        expect(text).toContain('- ticket: https://example.test/7');
        expect(text).toContain('- sub-agent: https://dash.test/jobs/kid');
    });

    it('says what is missing instead of leaving a blank', () => {
        const text = failureBundle(job({ failureMessage: null }), [], { jobUrl: 'u' });
        expect(text).toContain('Failure: no failure message recorded');
        expect(text).not.toContain('Last errors');
    });
});
