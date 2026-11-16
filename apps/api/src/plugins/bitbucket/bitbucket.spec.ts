import { describe, expect, it } from 'vitest';
import { createHmac } from 'crypto';
import { deliveryAuthentic, parseBitbucketWebhook } from './webhook-parser';

const bot = { uuid: '{bot-uuid}', name: 'Atlas Bot' };
const headers = { 'x-event-key': 'pullrequest:created', 'x-request-uuid': 'req-1' };

describe('bitbucket webhooks', () => {
    it('authenticates by URL token or by an HMAC a proxy added', () => {
        expect(deliveryAuthentic('s3cret', { headers: {}, rawBody: '{}', query: { token: 's3cret' } })).toBe(true);
        expect(deliveryAuthentic('s3cret', { headers: {}, rawBody: '{}', query: { token: 'wrong' } })).toBe(false);
        expect(deliveryAuthentic('', { headers: {}, rawBody: '{}', query: { token: '' } })).toBe(false);
        const hmac = createHmac('sha256', 's3cret').update('{}').digest('hex');
        expect(deliveryAuthentic('s3cret', { headers: { 'x-hub-signature': `sha256=${hmac}` }, rawBody: '{}' })).toBe(true);
        expect(deliveryAuthentic('s3cret', { headers: { 'x-hub-signature': `sha256=${hmac}` }, rawBody: '{"a":1}' })).toBe(false);
    });

    it('maps a new pull request to a pull_request work event', () => {
        const payload = {
            repository: { full_name: 'acme/portal' },
            actor: { display_name: 'Ada', uuid: '{ada}' },
            pullrequest: { id: 7, title: 'Add checkout', links: { html: { href: 'https://bitbucket.org/acme/portal/pull-requests/7' } }, source: { branch: { name: 'feat' } } },
        };
        const events = parseBitbucketWebhook({ rawBody: '{}', payload, eventKey: 'pullrequest:created', headers, bot });
        expect(events[0]).toMatchObject({
            type: 'work',
            deliveryId: 'bitbucket:req-1',
            work: { scope: 'acme/portal', number: 7, targetType: 'pull_request' },
            trigger: { event: 'pull_request', action: 'opened' },
        });
    });

    it('maps a new issue and ignores everything that is not a trigger', () => {
        const payload = { repository: { full_name: 'acme/portal' }, actor: { display_name: 'Ada' }, issue: { id: 3, title: 'Bug', content: { raw: 'broken' } } };
        expect(parseBitbucketWebhook({ rawBody: '{}', payload, eventKey: 'issue:created', headers, bot })[0]).toMatchObject({ type: 'work', work: { number: 3, targetType: 'issue' } });
        expect(parseBitbucketWebhook({ rawBody: '{}', payload, eventKey: 'repo:push', headers, bot })[0].type).toBe('ignored');
        expect(parseBitbucketWebhook({ rawBody: '{}', payload: { ...payload, actor: { uuid: '{bot-uuid}', display_name: 'Atlas Bot' } }, eventKey: 'issue:created', headers, bot })[0].type).toBe('ignored');
    });
});
