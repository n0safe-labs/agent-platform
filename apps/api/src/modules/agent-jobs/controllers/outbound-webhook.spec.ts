import { describe, expect, it, vi } from 'vitest';
import { deliverOutboundWebhook, renderOutboundMessage, type OutboundWebhookConfig } from './outbound-webhook';

const config: OutboundWebhookConfig = { url: 'https://hooks.example.com/x', template: 'json', events: ['job.failed'] };

describe('renderOutboundMessage', () => {
    it('keeps the event fields for JSON and uses Slack its one text field', () => {
        const json = JSON.parse(renderOutboundMessage(config, 'job.failed', '2026-01-01T00:00:00.000Z'));
        expect(json).toMatchObject({ event: 'job.failed', at: '2026-01-01T00:00:00.000Z', data: { repository: 'acme/app', number: 12 } });

        const slack = JSON.parse(renderOutboundMessage({ template: 'slack' }, 'review.completed'));
        expect(Object.keys(slack)).toEqual(['text']);
        expect(slack.text).toContain('Review completed');
    });
});

describe('deliverOutboundWebhook', () => {
    it('retries a failed attempt and records the successful one', async () => {
        const fetchImpl = vi.fn().mockResolvedValueOnce(new Response('nope', { status: 503 })).mockResolvedValueOnce(new Response('ok', { status: 200 }));
        const record = await deliverOutboundWebhook(config, 'job.failed', { fetchImpl: fetchImpl as never, delayMs: 0 });

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(record).toMatchObject({ ok: true, status: 200, attempts: 2, error: null });
    });

    it('reports a delivery that never succeeded, with the attempt count', async () => {
        const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
        const record = await deliverOutboundWebhook({ ...config, secret: 's3cret' }, 'approval.requested', { fetchImpl: fetchImpl as never, delayMs: 0 });

        expect(record).toMatchObject({ ok: false, attempts: 3, status: null, error: 'offline' });
        const headers = (fetchImpl.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers;
        expect(headers['x-agent-platform-event']).toBe('approval.requested');
        expect(headers['x-agent-platform-signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    });
});
