import { createHash, createHmac } from 'crypto';
import type { HostEvent } from '@agent-platform/plugin-sdk';
import { safeEqual } from '@/core/auth/token';

export interface BitbucketBotRef {
    uuid: string;
    name: string;
}

export interface BitbucketWebhookInput {
    rawBody: string;
    payload: Record<string, any>;
    /** `pullrequest:created`, `issue:updated`, `repo:push`... (Bitbucket's `X-Event-Key`). */
    eventKey: string;
    headers: Record<string, string | undefined>;
    bot: BitbucketBotRef | null;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** Bitbucket Cloud does not sign deliveries: the secret travels in the webhook URL. A signature is accepted when a proxy adds one. */
export function deliveryAuthentic(secret: string, delivery: { headers: Record<string, string | undefined>; rawBody: string; query?: Record<string, string> }): boolean {
    if (!secret) return false;
    if (delivery.query?.token && safeEqual(delivery.query.token, secret)) return true;
    const header = delivery.headers['x-hub-signature'];
    if (!header) return false;
    const expected = `sha256=${createHmac('sha256', secret).update(delivery.rawBody).digest('hex')}`;
    return safeEqual(header.trim().toLowerCase(), expected);
}

export function parseBitbucketWebhook(input: BitbucketWebhookInput): HostEvent[] {
    const { payload, eventKey, bot } = input;
    const unique = input.headers['x-request-uuid'] || input.headers['x-hook-uuid'];
    const base = `bitbucket:${unique || hash(input.rawBody)}`;
    const ignored = (reason: string): HostEvent[] => [{ type: 'ignored', deliveryId: base, reason }];
    const [kind, action] = eventKey.split(':');
    if (!kind || !action) return ignored('not a Bitbucket webhook');

    const repository = payload.repository?.full_name;
    if (typeof repository !== 'string' || !repository) return ignored(`event ${eventKey} carries no repository`);
    const actor = String(payload.actor?.display_name ?? payload.actor?.nickname ?? 'unknown');
    // A webhook echoes the bot's own changes; reacting to them would loop.
    if (bot && (payload.actor?.uuid === bot.uuid || actor === bot.name)) return ignored('event authored by the bot');

    if (kind === 'pullrequest') {
        const pr = payload.pullrequest ?? {};
        if (!Number.isFinite(Number(pr.id))) return ignored('pull request has no id');
        // Only a new or updated pull request asks for a review.
        if (action !== 'created' && action !== 'updated') return ignored(`pull request ${action} needs no work`);
        return [
            {
                type: 'work',
                deliveryId: base,
                work: {
                    scope: repository,
                    number: Number(pr.id),
                    targetType: 'pull_request',
                    title: typeof pr.title === 'string' ? pr.title : undefined,
                    url: pr.links?.html?.href,
                    labels: [],
                },
                trigger: {
                    event: 'pull_request',
                    action: action === 'created' ? 'opened' : 'synchronize',
                    actor,
                    targetType: 'pull_request',
                },
            },
        ];
    }

    if (kind === 'issue') {
        if (action !== 'created') return ignored(`issue ${action} needs no work`);
        const issue = payload.issue ?? {};
        if (!Number.isFinite(Number(issue.id))) return ignored('issue has no id');
        return [
            {
                type: 'work',
                deliveryId: base,
                work: {
                    scope: repository,
                    number: Number(issue.id),
                    targetType: 'issue',
                    title: typeof issue.title === 'string' ? issue.title : undefined,
                    url: issue.links?.html?.href,
                    labels: [],
                },
                trigger: {
                    event: 'issue_opened',
                    action: 'opened',
                    actor,
                    body: typeof issue.content?.raw === 'string' ? issue.content.raw : undefined,
                    targetType: 'issue',
                },
            },
        ];
    }

    // Comments and pushes are noise for the trigger policy: say so instead of silently dropping them.
    return ignored(`event ${eventKey} is not a trigger`);
}
