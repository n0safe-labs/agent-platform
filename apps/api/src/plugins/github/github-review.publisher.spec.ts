import { describe, expect, it, vi } from 'vitest';
import { GithubReviewPublisher, inlineBody } from './github-review.publisher';

type Call = Record<string, unknown>;

function publisher(createReview: () => unknown, checks?: Record<string, unknown>) {
    const checkMocks = {
        create: vi.fn(async () => ({ data: { id: 7 } })),
        update: vi.fn(async () => ({ data: { id: 7 } })),
        ...checks,
    };
    const pulls = { createReview: vi.fn(createReview), get: vi.fn() };
    const octokit = { rest: { pulls, checks: checkMocks } };
    const instance = new GithubReviewPublisher(async () => octokit as never, async () => octokit as never);
    /** The payload of a recorded call, typed loosely: these are mocks, not Octokit. */
    const call = (method: { mock: { calls: unknown[][] } }, index: number): Call => method.mock.calls[index][0] as Call;
    return { instance, pulls, checks: checkMocks, call };
}

const report = (findings: Array<Record<string, unknown>>, conclusion: 'success' | 'failure' = 'failure') =>
    ({ summary: 'The review body', findings, conclusion }) as never;

describe('GithubReviewPublisher', () => {
    it('posts one review with inline comments on the findings that carry a line, worst first', async () => {
        const { instance, pulls, call } = publisher(async () => ({ data: { html_url: 'https://github.com/acme/app/pull/4#review' } }));
        const result = await instance.publishReview('acme/app', {
            number: 4,
            commitSha: 'sha-head',
            report: report([
                { severity: 'minor', title: 'nit', body: 'b', file: 'a.ts', line: 3 },
                { severity: 'critical', title: 'bug', body: 'b', file: 'z.ts', line: 9 },
                { severity: 'info', title: 'note', body: 'b', file: 'a.ts' },
            ]),
        });
        expect(result).toEqual({ url: 'https://github.com/acme/app/pull/4#review', inline: 2 });
        const sent = call(pulls.createReview, 0);
        expect(sent).toMatchObject({ owner: 'acme', repo: 'app', pull_number: 4, commit_id: 'sha-head', event: 'REQUEST_CHANGES' });
        expect((sent.comments as Array<{ path: string }>).map((comment) => comment.path)).toEqual(['z.ts', 'a.ts']);
        expect((sent.comments as Array<Record<string, unknown>>)[0]).toMatchObject({ line: 9, side: 'RIGHT' });
    });

    it('only comments when no finding blocks the change', async () => {
        const { instance, pulls, call } = publisher(async () => ({ data: { html_url: 'u' } }));
        await instance.publishReview('acme/app', { number: 4, report: report([{ severity: 'minor', title: 'n', body: 'b', file: 'a.ts', line: 1 }], 'success') });
        expect(call(pulls.createReview, 0).event).toBe('COMMENT');
    });

    it('keeps the summary when GitHub refuses an inline line, instead of failing the review', async () => {
        let calls = 0;
        const { instance, pulls, call } = publisher(async () => {
            calls += 1;
            if (calls === 1) throw Object.assign(new Error('not part of the diff'), { status: 422 });
            return { data: { html_url: 'u' } };
        });
        const result = await instance.publishReview('acme/app', {
            number: 4,
            report: report([{ severity: 'major', title: 'bug', body: 'b', file: 'a.ts', line: 3 }]),
        });
        expect(result).toEqual({ url: 'u', inline: 0 });
        expect(pulls.createReview).toHaveBeenCalledTimes(2);
        const retry = call(pulls.createReview, 1);
        expect(retry.comments).toBeUndefined();
        expect(String(retry.body)).toContain('could not be attached');
    });

    it('renders the suggestion as an applyable block, and flags a finding with no line', () => {
        const body = inlineBody({ severity: 'major', title: 'T', body: 'B', file: 'a.ts', suggestion: 'x = ```bad```' }, true);
        expect(body).toContain('```suggestion');
        expect(body).toContain('🟧 **MAJOR: T**');
        expect(body).not.toContain('not part of the diff');
        expect(inlineBody({ severity: 'minor', title: 'T', body: 'B', file: 'a.ts' }, false)).toContain('not part of the diff');
    });

    it('creates the check, then updates it on the same id', async () => {
        const { instance, checks, call } = publisher(async () => ({ data: {} }));
        const created = await instance.setCheck('acme/app', { name: 'Agent review', commitSha: 'sha', status: 'in_progress', summary: 'running' });
        expect(created).toBe(7);
        const first = call(checks.create, 0);
        expect(first).toMatchObject({ head_sha: 'sha', status: 'in_progress' });
        expect(first.conclusion).toBeUndefined();
        await instance.setCheck('acme/app', { name: 'Agent review', commitSha: 'sha', status: 'completed', conclusion: 'failure', summary: 'done', id: 7 });
        expect(call(checks.update, 0)).toMatchObject({ check_run_id: 7, conclusion: 'failure' });
    });

    it('an App without the checks permission simply has no check', async () => {
        const { instance } = publisher(async () => ({ data: {} }), {
            create: vi.fn(async () => {
                throw Object.assign(new Error('forbidden'), { status: 403 });
            }),
        });
        expect(await instance.setCheck('acme/app', { name: 'Agent review', commitSha: 'sha', status: 'completed', summary: 's' })).toBeNull();
    });
});
