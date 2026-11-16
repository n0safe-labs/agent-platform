import { describe, expect, it } from 'vitest';
import { LinearPlatformPlugin, linearDeliveryAuthentic, linearSignature } from './linear.plugin';
import { parseLinearWebhook, splitIdentifier } from './webhook-parser';

const SECRET = 'linear-webhook-secret';
const bot = { id: 'u-bot', name: 'Atlas Bot', handle: '@atlas-bot' };

const issue = (action: string, extra: Record<string, unknown> = {}) => ({
    type: 'Issue',
    action,
    data: {
        id: 'i1',
        identifier: 'ENG-42',
        title: 'Checkout hangs',
        description: 'It hangs on submit',
        url: 'https://linear.app/acme/issue/ENG-42',
        team: { key: 'ENG', name: 'Engineering' },
        labels: [{ name: 'backend' }],
        creator: { id: 'u-ada', name: 'Ada' },
        ...extra,
    },
});

describe('linear signatures', () => {
    it('accepts only the HMAC of the exact body (or the URL token)', () => {
        const raw = JSON.stringify(issue('create'));
        expect(linearDeliveryAuthentic(SECRET, { headers: { 'linear-signature': linearSignature(SECRET, raw) }, rawBody: raw })).toBe(true);
        expect(linearDeliveryAuthentic(SECRET, { headers: { 'linear-signature': linearSignature(SECRET, `${raw} `) }, rawBody: raw })).toBe(false);
        expect(linearDeliveryAuthentic(SECRET, { headers: {}, rawBody: raw, query: { token: SECRET } })).toBe(true);
        expect(linearDeliveryAuthentic('', { headers: { 'linear-signature': linearSignature('', raw) }, rawBody: raw })).toBe(false);
    });
});

describe('linear payload mapping', () => {
    it('maps a new issue to an issue_opened work event scoped to the team', () => {
        const events = parseLinearWebhook({ rawBody: JSON.stringify(issue('create')), payload: issue('create'), bot });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            type: 'work',
            work: { scope: 'ENG', number: 42, targetType: 'issue', labels: ['backend'] },
            trigger: { event: 'issue_opened', action: 'opened', actor: 'Ada' },
        });
    });

    it('maps assignment and mentions', () => {
        const assigned = parseLinearWebhook({ rawBody: 'a', payload: issue('update', { assignee: { id: 'u-bot', name: 'Atlas Bot' } }), bot });
        expect(assigned[0]).toMatchObject({ type: 'work', trigger: { event: 'assigned', assigneeId: 'u-bot' } });
        const comment = { type: 'Comment', action: 'create', data: { body: '@atlas-bot please fix', issue: { identifier: 'ENG-42', title: 'T', team: { key: 'ENG' } }, user: { id: 'u-ada', name: 'Ada' } } };
        expect(parseLinearWebhook({ rawBody: JSON.stringify(comment), payload: comment, bot })[0]).toMatchObject({ trigger: { event: 'mention', commentBody: '@atlas-bot please fix' } });
    });

    it('never reacts to the bot itself, and ignores updates with no trigger', () => {
        expect(parseLinearWebhook({ rawBody: 'x', payload: issue('create', { creator: { id: 'u-bot', name: 'Atlas Bot' } }), bot })[0].type).toBe('ignored');
        expect(parseLinearWebhook({ rawBody: 'y', payload: issue('update'), bot })[0].type).toBe('ignored');
        expect(splitIdentifier('ENG-42')).toEqual({ key: 'ENG', number: 42 });
        expect(splitIdentifier('nope')).toBeNull();
    });
});

describe('Linear delivery replay', () => {
    const creds = { apiKey: 'lin_api_secret_key', webhookSecret: SECRET };
    function setup() {
        const fetchImpl = (async (_input: string, init: RequestInit = {}) => {
            const body = JSON.parse(String(init.body)) as { query: string };
            const data = body.query.includes('viewer')
                ? { viewer: { id: 'u-bot', name: 'Atlas Bot', displayName: 'Atlas Bot' } }
                : {};
            return new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
        }) as unknown as typeof fetch;
        const kv = new Map<string, unknown>([['credentials', creds]]);
        const ctx = {
            fetch: fetchImpl,
            store: { get: async (key: string) => kv.get(key) ?? null, set: async (key: string, value: unknown) => void kv.set(key, value) },
            logger: { warn: () => undefined },
            notify: () => undefined,
            urls: { api: 'http://api', web: 'http://web', publicApi: 'https://hooks.example.com' },
        };
        const registry = { context: async () => ctx, register: () => undefined };
        return { plugin: new LinearPlatformPlugin(registry as never), ctx: ctx as never, kv };
    }

    const payload = {
        type: 'Issue',
        action: 'create',
        data: { id: 'i1', identifier: 'ENG-42', title: 'Checkout hangs', description: 'It hangs', url: 'https://linear.app/acme/issue/ENG-42', team: { key: 'ENG' }, labels: [], creator: { id: 'u-ada', name: 'Ada' } },
    };

    it('keeps the delivery it parsed and re-parses it on replay', async () => {
        const { plugin, ctx, kv } = setup();
        const raw = JSON.stringify(payload);
        const events = await plugin.workSource.handleWebhook(ctx, { headers: { 'linear-signature': linearSignature(SECRET, raw) }, rawBody: raw });
        const deliveryId = events[0]!.deliveryId;

        expect((kv.get('recent-webhook-deliveries') as Array<{ deliveryId: string }>).some((entry) => entry.deliveryId === deliveryId)).toBe(true);
        const replay = await plugin.operations.replayWebhookDelivery!(ctx, deliveryId);

        expect(replay).toMatchObject({ deliveryId, event: 'Issue', action: 'create', payloadSummary: 'ENG-42 · Checkout hangs' });
        expect(replay.events[0]).toMatchObject({ type: 'work' });
        expect(replay.notes[0]).toContain('no job is started');
    });

    it('fails clearly for a delivery it no longer keeps', async () => {
        const { plugin, ctx } = setup();
        await expect(plugin.operations.replayWebhookDelivery!(ctx, 'gone')).rejects.toThrow(/not kept for replay/);
    });
});
