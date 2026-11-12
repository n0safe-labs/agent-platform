import { createHash } from 'crypto';
import type { HostEvent, TriggerEvent } from '@agent-platform/plugin-sdk';
import { adfToText } from './adf';

/** What the parser needs to know about the bot to recognise mentions, assignments and its own comments. */
export interface JiraBotRef {
    accountId: string;
    /** `@atlas`: how the core recognises a mention. */
    handle: string;
}

export interface JiraWebhookInput {
    rawBody: string;
    payload: Record<string, any>;
    bot: JiraBotRef | null;
    /** The site's own base URL, to build ticket links. */
    siteUrl: string;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** `PROJ-12` -> { scope: 'PROJ', number: 12 }. */
export function splitKey(key: unknown): { scope: string; number: number } | null {
    const match = typeof key === 'string' ? /^([A-Za-z][A-Za-z0-9_]*)-(\d+)$/.exec(key.trim()) : null;
    return match ? { scope: match[1], number: Number(match[2]) } : null;
}

const labelsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((label): label is string => typeof label === 'string') : []);

/** Labels present in the new value of a changelog item and absent from the old one (Jira writes them space-separated). */
export function addedLabels(item: { fromString?: unknown; toString?: unknown }): string[] {
    const split = (value: unknown) => (typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : []);
    const before = new Set(split(item.fromString));
    return split(item.toString).filter((label) => !before.has(label));
}

/**
 * Jira webhook -> platform events. Pure: no I/O.
 *
 * Jira has no delivery id, so one is derived from the body: a retried delivery is byte-identical and therefore dedupes,
 * while two different events never collide. An event that carries several triggers (two labels added at once) yields
 * one platform event each, with a stable suffix.
 *
 * Comments are normalised to the same vocabulary GitHub uses (`issue_comment`/`created`, `issues`/`labeled`...), with
 * mentions of the bot rewritten to its handle, so the trigger and policy code never needs to know which platform spoke.
 */
export function parseJiraWebhook(input: JiraWebhookInput): HostEvent[] {
    const { payload, bot, siteUrl, rawBody } = input;
    const base = `jira:${hash(rawBody)}`;
    const ignored = (reason: string): HostEvent[] => [{ type: 'ignored', deliveryId: base, reason }];

    const event = typeof payload.webhookEvent === 'string' ? payload.webhookEvent : '';
    const issue = payload.issue as Record<string, any> | undefined;
    const key = splitKey(issue?.key);
    if (!event) return ignored('not a Jira webhook');
    if (!issue || !key) return ignored(`event ${event} carries no issue`);

    const fields = (issue.fields ?? {}) as Record<string, any>;
    const textOptions = { botAccountId: bot?.accountId ?? null, botHandle: bot?.handle ?? null };
    const scope = typeof fields.project?.key === 'string' ? fields.project.key : key.scope;
    const work = {
        scope,
        number: key.number,
        targetType: 'issue' as const,
        title: typeof fields.summary === 'string' ? fields.summary : undefined,
        url: `${siteUrl.replace(/\/+$/, '')}/browse/${scope}-${key.number}`,
        labels: labelsOf(fields.labels),
    };

    // Never react to the bot itself or to other apps: its own comments quote its handle and would loop forever.
    const isOwn = (account: { accountId?: string; accountType?: string } | undefined) =>
        Boolean(account && ((bot && account.accountId === bot.accountId) || account.accountType === 'app'));
    const nameOf = (account: { displayName?: string; accountId?: string } | undefined) => account?.displayName ?? account?.accountId ?? 'unknown';
    // Jira has no repository-style association. Whoever can comment on a (private) project is on the team; a policy's
    // allow-list of actors still narrows it.
    const trusted = 'MEMBER';

    const make = (suffix: string, trigger: Omit<TriggerEvent, 'targetType' | 'authorAssociation'>): HostEvent => ({
        type: 'work',
        deliveryId: suffix ? `${base}:${suffix}` : base,
        work: { ...work, commentId: undefined },
        trigger: { targetType: 'issue', authorAssociation: trusted, ...trigger },
    });

    if (event === 'comment_created') {
        const comment = payload.comment as Record<string, any> | undefined;
        if (!comment) return ignored('comment event without a comment');
        if (isOwn(comment.author)) return ignored('event authored by a bot');
        const out = make('', { event: 'issue_comment', action: 'created', actor: nameOf(comment.author), commentBody: adfToText(comment.body, textOptions) });
        if (out.type === 'work' && comment.id !== undefined && Number.isFinite(Number(comment.id))) out.work.commentId = Number(comment.id);
        return [out];
    }

    if (event === 'jira:issue_created') {
        const reporter = (payload.user ?? fields.reporter) as Record<string, any> | undefined;
        if (isOwn(reporter)) return ignored('event authored by a bot');
        return [make('', { event: 'issues', action: 'opened', actor: nameOf(reporter), body: adfToText(fields.description, textOptions) })];
    }

    if (event === 'jira:issue_updated') {
        const actor = payload.user as Record<string, any> | undefined;
        if (isOwn(actor)) return ignored('event authored by a bot');
        const items = (Array.isArray(payload.changelog?.items) ? payload.changelog.items : []) as Array<Record<string, any>>;
        const out: HostEvent[] = [];
        for (const item of items) {
            const field = String(item.field ?? '').toLowerCase();
            if (field === 'labels') {
                for (const label of addedLabels(item)) out.push(make(`label:${label}`, { event: 'issues', action: 'labeled', actor: nameOf(actor), label }));
            } else if (field === 'assignee' && typeof item.to === 'string' && item.to) {
                out.push(make(`assignee:${item.to}`, { event: 'issues', action: 'assigned', actor: nameOf(actor), assigneeId: item.to }));
            }
        }
        return out.length ? out : ignored('issue update without a label or assignee change');
    }

    return ignored(`event ${event} is not a trigger`);
}
