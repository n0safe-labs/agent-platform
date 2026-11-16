import { describe, expect, it, vi } from 'vitest';
import { NotificationDelivery, cleanDeliveryError, deliverWebhook, withRetry, webhookPayload } from './notifications.delivery';
import { digestContent } from './notifications.digest';

const content = digestContent({
    user: 'alice',
    frequency: 'daily',
    windowHours: 24,
    sources: [
        {
            project: 'acme/app',
            entry: { id: 'failure:j1', kind: 'failure', title: 'Job failed with ghp_abcdefghijklmnopqrstuvwx', detail: 'tests failed', at: '2026-06-01T10:00:00.000Z', link: '/jobs/j1', jobId: 'j1', actor: 'alice' },
        },
    ],
    generatedAt: new Date('2026-06-01T12:00:00.000Z'),
});

describe('webhook payload', () => {
    it('posts the digest text plus a small machine payload, with no configuration or secret in it', () => {
        const payload = webhookPayload(content, 'alice');
        expect(payload.text).toBe(content.text);
        expect(payload.json).toMatchObject({ version: 1, event: 'notification.digest', user: 'alice', windowHours: 24, counts: { failures: 1 }, links: ['/jobs/j1'] });
        expect(Object.keys(payload.json).sort()).toEqual(['counts', 'event', 'generatedAt', 'links', 'text', 'title', 'user', 'version', 'windowHours']);
        const serialized = JSON.stringify(payload);
        expect(serialized).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
        expect(serialized).toContain('[redacted]');
        expect(serialized).not.toContain('AGENT_TEAM_NOTIFICATIONS_WEBHOOK');
        expect(serialized).not.toContain('https://hooks');
    });
});

describe('retry with backoff', () => {
    it('retries a transient failure with exponential delays and returns the eventual result', async () => {
        const delays: number[] = [];
        let calls = 0;
        const result = await withRetry(
            async () => {
                calls += 1;
                if (calls < 3) throw new Error('flaky');
                return 'ok';
            },
            { attempts: 3, baseDelayMs: 100, sleep: async (ms) => void delays.push(ms) },
        );
        expect(result).toBe('ok');
        expect(calls).toBe(3);
        expect(delays).toEqual([100, 200]);
    });

    it('gives up after the last attempt', async () => {
        let calls = 0;
        await expect(
            withRetry(
                async () => {
                    calls += 1;
                    throw new Error('down');
                },
                { attempts: 2, baseDelayMs: 1, sleep: async () => undefined },
            ),
        ).rejects.toThrow('down');
        expect(calls).toBe(2);
    });

    it('does not retry a 4xx from the webhook', async () => {
        let calls = 0;
        const fetchImpl = (async () => {
            calls += 1;
            return new Response(null, { status: 403 });
        }) as unknown as typeof fetch;
        await expect(deliverWebhook({ url: 'https://hooks.example.com/x', text: 't', json: {}, fetchImpl, baseDelayMs: 1 })).rejects.toThrow('webhook answered 403');
        expect(calls).toBe(1);
    });

    it('retries a 5xx, then succeeds', async () => {
        const bodies: string[] = [];
        let calls = 0;
        const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
            calls += 1;
            bodies.push(String(init?.body));
            return new Response(null, { status: calls === 1 ? 503 : 200 });
        }) as unknown as typeof fetch;
        await deliverWebhook({ url: 'https://hooks.example.com/x', text: 'digest text', json: { event: 'notification.digest' }, fetchImpl, baseDelayMs: 1, sleep: async () => undefined });
        expect(calls).toBe(2);
        expect(JSON.parse(bodies[1]!)).toMatchObject({ text: 'digest text', event: 'notification.digest' });
    });
});

describe('e-mail channel', () => {
    const deliveryWith = (entries: unknown[]) => new NotificationDelivery({ enabledNotifiers: async () => entries } as never);

    it('reports unavailable when no e-mail notifier is installed', async () => {
        const state = await deliveryWith([{ plugin: { manifest: { id: 'webhook', name: 'Webhook', description: 'Post to a URL' } } }]).emailState();
        expect(state.available).toBe(false);
        expect(state.reason).toMatch(/No e-mail notifier/);
    });

    it('uses the enabled e-mail notifier and hands it the digest', async () => {
        const notify = vi.fn().mockResolvedValue(undefined);
        const delivery = deliveryWith([{ plugin: { manifest: { id: 'email', name: 'E-mail', description: 'Send mail' }, notify }, ctx: {} }]);
        expect(await delivery.emailState()).toEqual({ available: true, reason: null, notifier: 'email' });
        expect(await delivery.sendEmail('alice', content)).toBe('email');
        expect(notify).toHaveBeenCalledTimes(1);
        const notice = notify.mock.calls[0]![1] as Record<string, unknown>;
        expect(notice).toMatchObject({ title: content.title, repository: 'notification-digest:alice', summary: content.text });
        expect(JSON.stringify(notice)).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
    });

    it('refuses to send when the notifier disappeared', async () => {
        await expect(new NotificationDelivery({ enabledNotifiers: async () => [] } as never).sendEmail('alice', content)).rejects.toThrow(/No e-mail notifier/);
    });
});

describe('delivery errors', () => {
    it('keeps a diagnostic short and redacted', () => {
        const message = cleanDeliveryError(new Error('POST https://hooks.example.com/services/T0/B0?tkn=supersecret failed with ghp_abcdefghijklmnopqrstuvwx'));
        expect(message.length).toBeLessThanOrEqual(300);
        expect(message).not.toContain('supersecret');
        expect(message).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
    });
});
