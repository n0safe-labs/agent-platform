import { describe, expect, it } from 'vitest';
import { addedAssignees, addedLabels, associationOf, parseGitlabWebhook } from './webhook-parser';

const bot = { username: 'atlas-bot', id: 99 };
const parse = (payload: Record<string, unknown>, headers: Record<string, string> = {}, association = 'MEMBER') =>
    parseGitlabWebhook({ rawBody: JSON.stringify(payload), headers, payload, bot, association });
const project = { path_with_namespace: 'grp/sub/app' };

describe('parseGitlabWebhook', () => {
    it('maps a comment on an issue to issue_comment, keeping nested group paths and the actor role', () => {
        const [event] = parse(
            { object_kind: 'note', project, user: { username: 'ann', id: 1 }, object_attributes: { id: 5, note: '@atlas-bot please fix', noteable_type: 'Issue' }, issue: { iid: 7, title: 'Bug' } },
            { 'x-gitlab-event-uuid': 'u-1' },
            'OWNER',
        );
        expect(event).toMatchObject({
            type: 'work',
            deliveryId: 'gitlab:u-1',
            work: { scope: 'grp/sub/app', number: 7, targetType: 'issue', commentId: 5 },
            trigger: { event: 'issue_comment', action: 'created', actor: 'ann', authorAssociation: 'OWNER', commentBody: '@atlas-bot please fix' },
        });
    });

    it('a comment on a merge request is a pull_request comment', () => {
        const [event] = parse({ object_kind: 'note', project, user: { username: 'ann' }, object_attributes: { id: 6, note: 'x', noteable_type: 'MergeRequest' }, merge_request: { iid: 3, title: 'T' } });
        expect(event).toMatchObject({ work: { number: 3, targetType: 'pull_request' }, trigger: { event: 'issue_comment', targetType: 'pull_request' } });
    });

    it('never reacts to the bot itself, or to system notes', () => {
        expect(parse({ object_kind: 'note', project, user: { username: 'atlas-bot' }, object_attributes: { note: 'hi', noteable_type: 'Issue' }, issue: { iid: 1 } })[0]).toMatchObject({ type: 'ignored', reason: 'event authored by a bot' });
        expect(parse({ object_kind: 'note', project, user: { username: 'ann' }, object_attributes: { note: 'x', system: true, noteable_type: 'Issue' }, issue: { iid: 1 } })[0]).toMatchObject({ type: 'ignored' });
    });

    it('opening an issue is an opened event with its description', () => {
        const [event] = parse({ object_kind: 'issue', project, user: { username: 'ann' }, object_attributes: { iid: 4, action: 'open', title: 'T', description: '@atlas-bot do it', url: 'https://g/i/4' }, labels: [{ title: 'bug' }] });
        expect(event).toMatchObject({ work: { number: 4, url: 'https://g/i/4', labels: ['bug'] }, trigger: { event: 'issues', action: 'opened', body: '@atlas-bot do it' } });
    });

    it('an update yields one event per added label and per new assignee, with stable suffixes', () => {
        const events = parse({
            object_kind: 'merge_request',
            project,
            user: { username: 'ann' },
            object_attributes: { iid: 2, action: 'update', title: 'T' },
            changes: { labels: { previous: [{ title: 'a' }], current: [{ title: 'a' }, { title: 'agent-ready' }, { title: 'b' }] }, assignees: { previous: [], current: [{ id: 99 }] } },
        }, { 'idempotency-key': 'k' });
        expect(events.map((e) => (e.type === 'work' ? `${e.deliveryId}|${e.trigger.action}|${e.trigger.label ?? e.trigger.assigneeId}` : e.type))).toEqual([
            'gitlab:k:label:agent-ready|labeled|agent-ready',
            'gitlab:k:label:b|labeled|b',
            'gitlab:k:assignee:99|assigned|99',
        ]);
        expect(events[0]).toMatchObject({ work: { targetType: 'pull_request' }, trigger: { event: 'pull_request' } });
    });

    it('ignores what is not a trigger and falls back to a body hash for the delivery id', () => {
        const [event] = parse({ object_kind: 'push', project, user: { username: 'ann' } });
        expect(event).toMatchObject({ type: 'ignored', deliveryId: expect.stringMatching(/^gitlab:[0-9a-f]{32}$/) });
        expect(parse({ object_kind: 'issue', project, user: { username: 'ann' }, object_attributes: { iid: 1, action: 'close' } })[0]).toMatchObject({ type: 'ignored' });
    });
});

describe('helpers', () => {
    it('maps roles to associations', () => {
        expect([50, 40, 30, 20, 10, 0].map(associationOf)).toEqual(['OWNER', 'MEMBER', 'MEMBER', 'COLLABORATOR', 'NONE', 'NONE']);
    });
    it('diffs labels and assignees', () => {
        expect(addedLabels({ previous: [], current: [{ title: 'x' }, 'y'] })).toEqual(['x', 'y']);
        expect(addedAssignees({ previous: [{ id: 1 }], current: [{ id: 1 }, { id: 2 }] })).toEqual([2]);
        expect(addedLabels(undefined)).toEqual([]);
    });
});
