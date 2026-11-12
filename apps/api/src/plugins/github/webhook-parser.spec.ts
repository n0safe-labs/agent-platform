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
});
