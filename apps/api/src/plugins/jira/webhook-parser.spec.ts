import { describe, expect, it } from 'vitest';
import { addedLabels, parseJiraWebhook, splitKey } from './webhook-parser';

const bot = { accountId: 'acc-bot', handle: '@atlas' };
const site = 'https://acme.atlassian.net';
const issue = (extra: Record<string, unknown> = {}) => ({ id: '10001', key: 'PROJ-12', fields: { summary: 'Login is slow', project: { key: 'PROJ' }, labels: ['backend'], ...extra } });
const parse = (payload: Record<string, unknown>, botRef: typeof bot | null = bot) => parseJiraWebhook({ rawBody: JSON.stringify(payload), payload, bot: botRef, siteUrl: site });

describe('splitKey', () => {
    it('splits project key and number', () => {
        expect(splitKey('PROJ-12')).toEqual({ scope: 'PROJ', number: 12 });
        expect(splitKey('AB_C1-7')).toEqual({ scope: 'AB_C1', number: 7 });
    });
    it.each(['', 'PROJ', 'PROJ-', '12', 'PROJ-x', null, 5])('rejects %j', (value) => expect(splitKey(value)).toBeNull());
});

describe('addedLabels', () => {
    it('only the labels that are new', () => {
        expect(addedLabels({ fromString: 'a b', toString: 'a b atlas' })).toEqual(['atlas']);
        expect(addedLabels({ fromString: null, toString: 'x y' })).toEqual(['x', 'y']);
        expect(addedLabels({ fromString: 'a', toString: 'a' })).toEqual([]);
        expect(addedLabels({})).toEqual([]);
    });
});

describe('parseJiraWebhook', () => {
    const commentPayload = (body: unknown, author: Record<string, unknown> = { accountId: 'acc-alice', displayName: 'Alice' }) => ({
        webhookEvent: 'comment_created',
        issue: issue(),
        comment: { id: '555', author, body },
    });

    it('a comment mentioning the bot becomes the same event GitHub produces, with the mention rewritten to the handle', () => {
        const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'acc-bot', text: '@Atlas' } }, { type: 'text', text: ' please make this faster' }] }] };
        const [event] = parse(commentPayload(body));
        expect(event).toMatchObject({
            type: 'work',
            work: { scope: 'PROJ', number: 12, targetType: 'issue', title: 'Login is slow', url: 'https://acme.atlassian.net/browse/PROJ-12', commentId: 555, labels: ['backend'] },
            trigger: { event: 'issue_comment', action: 'created', actor: 'Alice', commentBody: '@atlas please make this faster', authorAssociation: 'MEMBER', targetType: 'issue' },
        });
    });

    it('older string bodies work too', () => {
        const [event] = parse(commentPayload('[~accountid:acc-bot] fix it'));
        expect(event).toMatchObject({ trigger: { commentBody: '@atlas fix it' } });
    });

    it('never reacts to the bot itself or to other apps', () => {
        expect(parse(commentPayload('hello @atlas', { accountId: 'acc-bot', displayName: 'Atlas' }))[0]).toMatchObject({ type: 'ignored', reason: 'event authored by a bot' });
        expect(parse(commentPayload('hello', { accountId: 'acc-x', accountType: 'app' }))[0]).toMatchObject({ type: 'ignored' });
    });

    it('a new ticket can carry the mention in its description', () => {
        const payload = { webhookEvent: 'jira:issue_created', user: { accountId: 'acc-alice', displayName: 'Alice' }, issue: issue({ description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hey ' }, { type: 'mention', attrs: { id: 'acc-bot', text: '@Atlas' } }] }] } }) };
        expect(parse(payload)[0]).toMatchObject({ trigger: { event: 'issues', action: 'opened', actor: 'Alice', body: 'Hey @atlas' } });
    });

    it('labels added in an update become `labeled` events, one per new label, with stable distinct ids', () => {
        const payload = { webhookEvent: 'jira:issue_updated', user: { accountId: 'acc-alice', displayName: 'Alice' }, issue: issue(), changelog: { items: [{ field: 'labels', fromString: 'backend', toString: 'backend atlas urgent' }] } };
        const events = parse(payload);
        expect(events.map((event) => event.type === 'work' && event.trigger.label)).toEqual(['atlas', 'urgent']);
        const ids = events.map((event) => event.deliveryId);
        expect(new Set(ids).size).toBe(2);
        expect(ids.every((id) => id.startsWith('jira:'))).toBe(true);
        expect(parse(payload).map((event) => event.deliveryId)).toEqual(ids); // a retried delivery dedupes
    });

    it('assigning the ticket becomes an `assigned` event carrying the account id (a string)', () => {
        const payload = { webhookEvent: 'jira:issue_updated', user: { accountId: 'acc-alice', displayName: 'Alice' }, issue: issue(), changelog: { items: [{ field: 'assignee', from: null, to: 'acc-bot' }] } };
        expect(parse(payload)[0]).toMatchObject({ trigger: { event: 'issues', action: 'assigned', assigneeId: 'acc-bot' } });
    });

    it('an update that changes neither is ignored, and so are unknown events and payloads without an issue', () => {
        expect(parse({ webhookEvent: 'jira:issue_updated', user: { accountId: 'a' }, issue: issue(), changelog: { items: [{ field: 'status', toString: 'Done' }] } })[0].type).toBe('ignored');
        expect(parse({ webhookEvent: 'sprint_started', issue: issue() })[0]).toMatchObject({ type: 'ignored', reason: expect.stringContaining('not a trigger') });
        expect(parse({ webhookEvent: 'comment_created' })[0]).toMatchObject({ type: 'ignored', reason: expect.stringContaining('no issue') });
        expect(parse({ foo: 1 })[0]).toMatchObject({ type: 'ignored', reason: 'not a Jira webhook' });
    });

    it('works before the bot is known: only mentions of the bot are lost, nothing crashes', () => {
        const [event] = parse(commentPayload('[~accountid:acc-bot] fix it'), null);
        expect(event).toMatchObject({ type: 'work', trigger: { commentBody: '@acc-bot fix it' } });
    });

    it('the delivery id depends on the body: different events never collide', () => {
        const a = parse(commentPayload('one'))[0].deliveryId;
        const b = parse(commentPayload('two'))[0].deliveryId;
        expect(a).not.toBe(b);
    });
});
