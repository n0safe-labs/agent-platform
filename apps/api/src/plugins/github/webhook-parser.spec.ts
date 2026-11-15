import { describe, expect, it } from 'vitest';
import { parseGithubWebhook } from './webhook-parser';

const repo = { full_name: 'acme/app' };
const alice = { login: 'alice', type: 'User' };
const parse = (event: string, payload: Record<string, unknown>, botLogins: string[] = ['atlas[bot]']) =>
    parseGithubWebhook({ event, deliveryId: 'd-1', payload, botLogins })[0];

describe('parseGithubWebhook', () => {
    it('turns an issue comment into a work event with the commenter\'s association and the comment id', () => {
        const event = parse('issue_comment', {
            action: 'created', repository: repo, sender: alice,
            issue: { number: 7, title: 'Bug', html_url: 'u', author_association: 'NONE' },
            comment: { id: 99, body: 'hi @atlas', author_association: 'MEMBER' },
        });
        expect(event).toMatchObject({
            type: 'work',
            deliveryId: 'd-1',
            work: { scope: 'acme/app', number: 7, targetType: 'issue', title: 'Bug', url: 'u', commentId: 99 },
            trigger: { event: 'issue_comment', action: 'created', actor: 'alice', commentBody: 'hi @atlas', authorAssociation: 'MEMBER', targetType: 'issue' },
        });
    });

    it('recognises a PR comment (issue_comment + issue.pull_request) as a pull request', () => {
        const event = parse('issue_comment', { action: 'created', repository: repo, sender: alice, issue: { number: 3, pull_request: { url: 'x' } }, comment: { body: 'x' } });
        expect(event).toMatchObject({ type: 'work', work: { targetType: 'pull_request' }, trigger: { targetType: 'pull_request' } });
    });

    it.each(['pull_request', 'pull_request_review_comment'])('treats %s as a pull request', (name) => {
        expect(parse(name, { action: 'opened', repository: repo, sender: alice, pull_request: { number: 5, title: 'P', body: 'b', author_association: 'MEMBER' } })).toMatchObject({
            type: 'work',
            work: { number: 5, targetType: 'pull_request', title: 'P' },
            trigger: { body: 'b', authorAssociation: 'MEMBER' },
        });
    });

    it('carries labels and assignees for the policy', () => {
        expect(parse('issues', { action: 'labeled', repository: repo, sender: alice, issue: { number: 1 }, label: { name: 'atlas' } })).toMatchObject({ trigger: { label: 'atlas' } });
        expect(parse('issues', { action: 'assigned', repository: repo, sender: alice, issue: { number: 1 }, assignee: { id: 555, login: 'helper' } })).toMatchObject({ trigger: { assigneeId: 555 } });
    });

    it('ignores events authored by bots: type Bot, [bot] logins, and the bot\'s own speaking account', () => {
        const base = { action: 'created', repository: repo, issue: { number: 1 }, comment: { body: '@atlas' } };
        for (const sender of [{ login: 'x', type: 'Bot' }, { login: 'dependabot[bot]' }, { login: 'Atlas[bot]' }]) {
            expect(parse('issue_comment', { ...base, sender })).toEqual({ type: 'ignored', deliveryId: 'd-1', reason: 'event authored by a bot' });
        }
        // A real account used as the bot's voice must not trigger itself (case-insensitive).
        const speaker = parse('issue_comment', { ...base, sender: { login: 'Atlas-Helper', type: 'User' } }, ['atlas[bot]', 'atlas-helper']);
        expect(speaker).toMatchObject({ type: 'ignored', reason: 'event authored by a bot' });
        expect(parse('issue_comment', { ...base, sender: alice }).type).toBe('work');
    });

    it.each(['installation', 'installation_repositories', 'repository', 'member', 'projects_v2'])('routes %s to a directory refresh, not to work', (name) => {
        const event = parse(name, { action: 'added', installation: { id: 1 } });
        expect(event).toEqual({ type: 'directory-changed', deliveryId: 'd-1', reason: `${name}.added` });
    });

    it('ignores pings and events without repository/issue context', () => {
        expect(parse('ping', { zen: 'x' })).toMatchObject({ type: 'ignored', reason: 'ping' });
        expect(parse('push', { repository: repo })).toMatchObject({ type: 'ignored', reason: 'event carries no repository/issue context' });
        expect(parse('issues', { action: 'opened', issue: { number: 1 } })).toMatchObject({ type: 'ignored' });
    });

    it('tolerates a missing sender and malformed numbers', () => {
        const event = parse('issues', { action: 'opened', repository: repo, issue: { number: 2, title: 'T' } });
        expect(event).toMatchObject({ type: 'work', trigger: { actor: 'unknown' } });
        expect(parse('issues', { action: 'assigned', repository: repo, sender: alice, issue: { number: 1 }, assignee: { id: 'nope' } })).toMatchObject({ trigger: { assigneeId: undefined } });
    });
    describe('CI deliveries', () => {
        const suite = (over: Record<string, unknown> = {}, action = 'completed') => ({
            action,
            repository: { full_name: 'acme/app', html_url: 'https://github.com/acme/app' },
            sender: { login: 'github-actions[bot]', type: 'Bot' },
            check_suite: {
                id: 1,
                head_branch: 'agent/issue-7/11111111-2222-3333-4444-555555555555',
                head_sha: 'abc123',
                status: 'completed',
                conclusion: 'failure',
                url: 'https://api.github.com/repos/acme/app/check-suites/1',
                pull_requests: [{ number: 12, url: 'https://api.github.com/repos/acme/app/pulls/12', head: { ref: 'agent/issue-7/x' } }],
                ...over,
            },
        });

        it('turns a failed check suite on an agent branch into ci_completed, even though the sender is a bot', () => {
            expect(parse('check_suite', suite())).toEqual({
                type: 'ci_completed',
                deliveryId: 'd-1',
                repository: 'acme/app',
                branch: 'agent/issue-7/11111111-2222-3333-4444-555555555555',
                headSha: 'abc123',
                conclusion: 'failure',
                prNumbers: [12],
                url: 'https://github.com/acme/app/commit/abc123/checks',
                source: 'check_suite',
                runId: 1,
                runAttempt: 1,
                defaultBranch: null,
            });
        });

        it('reads a workflow run with its own address, name, attempt and default branch', () => {
            const event = parse('workflow_run', {
                action: 'completed',
                repository: { full_name: 'acme/app', default_branch: 'main' },
                workflow_run: { id: 9, run_attempt: 2, name: 'CI', head_branch: 'main', head_sha: 'def456', conclusion: 'timed_out', html_url: 'https://github.com/acme/app/actions/runs/9', pull_requests: [] },
            });
            expect(event).toMatchObject({
                type: 'ci_completed',
                branch: 'main',
                conclusion: 'timed_out',
                prNumbers: [],
                url: 'https://github.com/acme/app/actions/runs/9',
                source: 'workflow_run',
                name: 'CI',
                runId: 9,
                runAttempt: 2,
                defaultBranch: 'main',
            });
        });

        it('also parses a failed check suite on the default branch, for automatic investigation', () => {
            const event = parse('check_suite', {
                ...suite({ head_branch: 'main', conclusion: 'timed_out' }),
                repository: { full_name: 'acme/app', default_branch: 'main', html_url: 'https://github.com/acme/app' },
            });
            expect(event).toMatchObject({ type: 'ci_completed', branch: 'main', conclusion: 'timed_out', defaultBranch: 'main', runAttempt: 1 });
        });

        it('ignores runs that are not finished, not on an agent or default branch, or without a conclusion', () => {
            expect(parse('check_suite', suite({}, 'requested'))).toMatchObject({ type: 'ignored' });
            expect(parse('check_suite', { ...suite({ head_branch: 'feature/x' }), repository: { full_name: 'acme/app', default_branch: 'main' } })).toMatchObject({ type: 'ignored', reason: expect.stringContaining('neither an agent branch nor the default branch') });
            expect(parse('check_suite', suite({ head_branch: null }))).toMatchObject({ type: 'ignored' });
            expect(parse('check_suite', suite({ conclusion: null }))).toMatchObject({ type: 'ignored' });
            expect(parse('workflow_run', { action: 'requested', repository: { full_name: 'acme/app' }, workflow_run: {} })).toMatchObject({ type: 'ignored' });
        });
    });
});
