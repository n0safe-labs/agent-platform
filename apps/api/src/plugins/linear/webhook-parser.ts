import { createHash } from 'crypto';
import type { HostEvent, TriggerEvent } from '@agent-platform/plugin-sdk';

export interface LinearBotRef {
    id: string;
    name: string;
    handle: string;
}

export interface LinearWebhookInput {
    rawBody: string;
    payload: Record<string, any>;
    bot: LinearBotRef | null;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** `ENG-42` -> `{ key: 'ENG', number: 42 }`. */
export function splitIdentifier(identifier: string): { key: string; number: number } | null {
    const match = /^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/.exec(identifier.trim());
    return match ? { key: match[1], number: Number(match[2]) } : null;
}

const names = (labels: unknown): string[] =>
    Array.isArray(labels) ? labels.map((label) => (typeof label === 'string' ? label : (label as { name?: string })?.name)).filter((name): name is string => Boolean(name)) : [];

/**
 * Linear webhook -> platform events. Pure: no I/O.
 *
 * Linear signs every delivery with an HMAC (checked by the caller) and retries with the same body, so the delivery id
 * is a hash of the raw body: a retry can never start a second job. Work is scoped to the team key (`ENG`), which is
 * what the core's bindings expect.
 */
export function parseLinearWebhook(input: LinearWebhookInput): HostEvent[] {
    const { payload, bot } = input;
    const base = `linear:${hash(input.rawBody)}`;
    const ignored = (reason: string): HostEvent[] => [{ type: 'ignored', deliveryId: base, reason }];
    const type = typeof payload.type === 'string' ? payload.type : '';
    const action = typeof payload.action === 'string' ? payload.action : '';
    const data = (payload.data ?? {}) as Record<string, any>;
    if (!type) return ignored('not a Linear webhook');

    const actor = String(data.creator?.name ?? data.user?.name ?? 'unknown');
    if (bot && (data.creator?.id === bot.id || data.user?.id === bot.id || actor === bot.name)) return ignored('event authored by the bot');

    if (type === 'Comment') {
        const identifier = String(data.issue?.identifier ?? '');
        const split = splitIdentifier(identifier);
        if (!split) return ignored('comment carries no issue identifier');
        const body = typeof data.body === 'string' ? data.body : '';
        const mentions = bot ? body.toLowerCase().includes(bot.handle.toLowerCase()) : false;
        const trigger: TriggerEvent = {
            event: mentions ? 'mention' : 'issue_comment',
            action: action || 'create',
            actor,
            commentBody: body,
            targetType: 'issue',
        };
        return [
            {
                type: 'work',
                deliveryId: base,
                work: {
                    scope: split.key,
                    number: split.number,
                    targetType: 'issue',
                    title: data.issue?.title,
                    url: data.issue?.url,
                    labels: names(data.issue?.labels),
                },
                trigger,
            },
        ];
    }

    if (type !== 'Issue') return ignored(`event ${type} is not a trigger`);
    const identifier = String(data.identifier ?? '');
    const split = splitIdentifier(identifier);
    const scope = String(data.team?.key ?? split?.key ?? '');
    if (!split || !scope) return ignored('issue carries no team identifier');
    if (action === 'remove') return ignored('issue removed');

    const labels = names(data.labels);
    const work = {
        scope,
        number: split.number,
        targetType: 'issue' as const,
        title: typeof data.title === 'string' ? data.title : undefined,
        url: typeof data.url === 'string' ? data.url : undefined,
        labels,
    };
    const assignedToBot = bot && (data.assignee?.id === bot.id || data.assignee?.name === bot.name);
    if (assignedToBot) {
        return [
            {
                type: 'work',
                deliveryId: `${base}:assigned`,
                work,
                trigger: { event: 'assigned', action: 'assigned', actor, assigneeId: bot!.id, targetType: 'issue' },
            },
        ];
    }
    if (bot && labels.some((label) => label.toLowerCase() === bot.handle.replace(/^@/, '').toLowerCase())) {
        return [
            {
                type: 'work',
                deliveryId: `${base}:label`,
                work,
                trigger: { event: 'issue_label', action: 'labeled', actor, label: bot.handle.replace(/^@/, ''), targetType: 'issue' },
            },
        ];
    }
    if (action === 'create') {
        return [
            {
                type: 'work',
                deliveryId: base,
                work,
                trigger: { event: 'issue_opened', action: 'opened', actor, body: typeof data.description === 'string' ? data.description : undefined, targetType: 'issue' },
            },
        ];
    }
    return ignored('issue update without a trigger');
}
