import { describe, expect, it } from 'vitest';
import { reviewMarkdown, reviewSummary, shareJobLink } from './job-export';
import type { DiffAnnotation } from './job-annotations';

const annotation = (overrides: Partial<DiffAnnotation> = {}): DiffAnnotation => ({
    id: 'a1',
    file: 'src/checkout.ts',
    startLine: 12,
    endLine: 14,
    text: 'This retry can double-charge.',
    createdAt: '2026-01-01T00:00:00.000Z',
    resolved: false,
    ...overrides,
});

const job = {
    id: 'job-1',
    title: 'Checkout crashes',
    sourceRef: 'acme/shop#7',
    repositoryFullName: 'acme/shop',
    state: 'SUCCEEDED',
    role: 'issue_solver',
    agentProvider: 'anthropic',
    agentModel: 'claude',
    pullRequestUrl: 'https://example.test/pr/1',
    branchName: 'agent/checkout',
};

describe('review export', () => {
    it('writes the job, the files and every selected comment grouped by file', () => {
        const markdown = reviewMarkdown(
            job,
            [annotation(), annotation({ id: 'a2', file: 'src/cart.ts', startLine: 3, endLine: 3, resolved: true, text: 'Done already' })],
            [{ path: 'src/checkout.ts', additions: 4, deletions: 1 }],
            'https://dash.test',
        );
        expect(markdown).toContain('# Review: Checkout crashes');
        expect(markdown).toContain('https://dash.test/jobs/job-1');
        expect(markdown).toContain('- `src/checkout.ts` (+4 −1)');
        expect(markdown).toContain('**lines 12–14**');
        expect(markdown).toContain('> This retry can double-charge.');
        expect(markdown).toContain('### `src/cart.ts`');
        expect(markdown).toContain('_(resolved)_');
    });

    it('marks an empty export instead of inventing comments', () => {
        expect(reviewMarkdown(job, [], [], 'https://dash.test')).toContain('_No diff comments selected._');
    });

    it('summarizes open comments per file and keeps the share link', () => {
        const summary = reviewSummary(job, [annotation(), annotation({ id: 'a2', file: 'src/cart.ts' }), annotation({ id: 'a3', resolved: true })], 'https://dash.test/');
        expect(summary).toContain('2 open comments across 2 files, 1 resolved');
        expect(summary).toContain('https://dash.test/jobs/job-1');
        expect(shareJobLink('https://dash.test/', 'job-2')).toBe('https://dash.test/jobs/job-2');
    });
});
