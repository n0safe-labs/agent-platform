import { describe, expect, it } from 'vitest';
import { WebhookFormatError } from '@agent-platform/plugin-sdk';
import { mapPayload, renderTemplate } from './template';
import { webhookDeliveryAuthentic, webhookSignature } from './webhook.plugin';

const payload = JSON.stringify({ issue: { title: 'Disk full', body: 'The node is out of space', number: 12, labels: ['ops'] }, repo: 'acme/app' });

describe('webhook template mapping', () => {
    it('renders placeholders and keeps JSON types', () => {
        expect(renderTemplate({ title: '{{issue.title}}', labels: '{{issue.labels}}' }, JSON.parse(payload))).toEqual({ title: 'Disk full', labels: ['ops'] });
        expect(renderTemplate({ title: 'Issue {{issue.number}}: {{issue.title}}' }, JSON.parse(payload))).toEqual({ title: 'Issue 12: Disk full' });
    });

    it('maps a payload to a job and refuses one without a title', () => {
        const mapped = mapPayload('{"title":"{{issue.title}}","body":"{{issue.body}}","number":"{{issue.number}}","labels":"{{issue.labels}}"}', 'acme/app', payload);
        expect(mapped).toMatchObject({ title: 'Disk full', body: 'The node is out of space', scope: 'acme/app', number: 12, labels: ['ops'] });
        expect(() => mapPayload('{"body":"{{issue.body}}"}', 'acme/app', payload)).toThrow(WebhookFormatError);
        expect(() => mapPayload('{"title":"{{issue.title}}"}', '', payload)).toThrow(WebhookFormatError);
        expect(() => mapPayload('not json', 'acme/app', payload)).toThrow(WebhookFormatError);
        expect(() => mapPayload('{"title":"x"}', 'acme/app', 'nope')).toThrow(WebhookFormatError);
    });

    it('uses the scope rendered by the template over the default', () => {
        expect(mapPayload('{"title":"{{issue.title}}","scope":"{{repo}}"}', 'fallback', payload).scope).toBe('acme/app');
    });
});

describe('webhook signatures', () => {
    it('accepts the HMAC of the exact body, with or without the sha256= prefix, or the URL token', () => {
        const signature = webhookSignature('s3cret', payload);
        expect(webhookDeliveryAuthentic('s3cret', { headers: { 'x-webhook-signature': `sha256=${signature}` }, rawBody: payload })).toBe(true);
        expect(webhookDeliveryAuthentic('s3cret', { headers: { 'x-hub-signature-256': signature }, rawBody: payload })).toBe(true);
        expect(webhookDeliveryAuthentic('s3cret', { headers: {}, rawBody: payload, query: { token: 's3cret' } })).toBe(true);
        expect(webhookDeliveryAuthentic('s3cret', { headers: { 'x-webhook-signature': signature }, rawBody: `${payload} ` })).toBe(false);
    });
});
