import { createHash } from 'crypto';
import type { HostEvent, TriggerEvent } from '@agent-platform/plugin-sdk';

export interface GitlabBotRef {
    username: string;
    id: number;
}

export interface GitlabWebhookInput {
    rawBody: string;
    headers: Record<string, string | undefined>;
    payload: Record<string, any>;
    bot: GitlabBotRef | null;
    /** The actor's relationship to the project, resolved from their role by the caller (webhooks do not carry it). */
    association: string;
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** GitLab project roles -> the vocabulary the core's policies use. 50 = Owner, 30+ = can push, 20 = Reporter. */
export function associationOf(accessLevel: number): string {
    if (accessLevel >= 50) return 'OWNER';
    if (accessLevel >= 30) return 'MEMBER';
    if (accessLevel >= 20) return 'COLLABORATOR';
    return 'NONE';
}

const labelTitles = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((label) => (typeof label === 'string' ? label : (label as { title?: string })?.title)).filter((title): title is string => Boolean(title)) : [];

/** Labels in `current` and not in `previous` (the `changes.labels` shape of issue and merge request events). */
export function addedLabels(change: { previous?: unknown; current?: unknown } | undefined): string[] {
    const before = new Set(labelTitles(change?.previous));
    return labelTitles(change?.current).filter((label) => !before.has(label));
}

/** Ids assigned now and not before (`changes.assignees` on issues and merge requests). */
export function addedAssignees(change: { previous?: unknown; current?: unknown } | undefined): number[] {
    const ids = (value: unknown) => (Array.isArray(value) ? value.map((user) => Number((user as { id?: unknown })?.id)).filter(Number.isFinite) : []);
    const before = new Set(ids(change?.previous));
    return ids(change?.current).filter((id) => !before.has(id));
}

/**
 * GitLab webhook -> platform events. Pure: no I/O.
 *
 * The delivery id is GitLab's own event UUID (or Idempotency-Key) when present, else a hash of the body, always prefixed
 * so ids never collide with another platform's. A merge request or issue update that adds several labels yields one
 * event each, with a stable suffix. Comments on merge requests are normalised to `issue_comment` with
 * `targetType: 'pull_request'`, as GitHub sends them. Mentions need no rewriting: GitLab mentions are `@username`.
 */
export function parseGitlabWebhook(input: GitlabWebhookInput): HostEvent[] {
    const { payload, bot, headers } = input;
    const unique = headers['x-gitlab-event-uuid'] || headers['idempotency-key'];
    const base = `gitlab:${unique || hash(input.rawBody)}`;
    const ignored = (reason: string): HostEvent[] => [{ type: 'ignored', deliveryId: base, reason }];

    const kind = typeof payload.object_kind === 'string' ? payload.object_kind : '';
    const scope = payload.project?.path_with_namespace;
    if (!kind) return ignored('not a GitLab webhook');
    if (typeof scope !== 'string' || !scope) return ignored(`event ${kind} carries no project`);

    const user = payload.user as { username?: string; id?: number } | undefined;
    // Never react to the bot itself: its own comments mention people and would loop.
    if (bot && (user?.username === bot.username || user?.id === bot.id)) return ignored('event authored by a bot');
    const actor = user?.username ?? 'unknown';
    const trusted = input.association;

    const make = (suffix: string, number: number, targetType: 'issue' | 'pull_request', work: { title?: string; url?: string; commentId?: number; labels?: string[] }, trigger: Omit<TriggerEvent, 'targetType' | 'authorAssociation' | 'actor'>): HostEvent => ({
        type: 'work',
        deliveryId: suffix ? `${base}:${suffix}` : base,
        work: { scope, number, targetType, ...work },
        trigger: { actor, targetType, authorAssociation: trusted, ...trigger },
    });

    if (kind === 'note') {
        const attributes = payload.object_attributes ?? {};
        if (attributes.system) return ignored('system note');
        const type = attributes.noteable_type;
        const item = type === 'Issue' ? payload.issue : type === 'MergeRequest' ? payload.merge_request : null;
        if (!item || !Number.isFinite(Number(item.iid))) return ignored(`comment on ${type ?? 'something'} is not a trigger`);
        const targetType = type === 'Issue' ? 'issue' : 'pull_request';
        return [
            make('', Number(item.iid), targetType, { title: item.title, url: item.url ?? attributes.url, commentId: Number(attributes.id) || undefined, labels: labelTitles(item.labels) }, {
                event: 'issue_comment',
                action: 'created',
                commentBody: typeof attributes.note === 'string' ? attributes.note : '',
            }),
        ];
    }

    if (kind === 'issue' || kind === 'merge_request') {
        const attributes = payload.object_attributes ?? {};
        const iid = Number(attributes.iid);
        if (!Number.isFinite(iid)) return ignored(`${kind} event without a number`);
        const targetType = kind === 'issue' ? 'issue' : 'pull_request';
        const event = kind === 'issue' ? 'issues' : 'pull_request';
        const work = { title: attributes.title, url: attributes.url, labels: labelTitles(payload.labels ?? attributes.labels) };
        const out: HostEvent[] = [];
        if (attributes.action === 'open') {
            out.push(make('', iid, targetType, work, { event, action: 'opened', body: typeof attributes.description === 'string' ? attributes.description : '' }));
        } else if (attributes.action === 'update') {
            for (const label of addedLabels(payload.changes?.labels)) out.push(make(`label:${label}`, iid, targetType, work, { event, action: 'labeled', label }));
            for (const id of addedAssignees(payload.changes?.assignees)) out.push(make(`assignee:${id}`, iid, targetType, work, { event, action: 'assigned', assigneeId: id }));
        }
        return out.length ? out : ignored(`${kind} ${attributes.action ?? 'event'} is not a trigger`);
    }

    return ignored(`event ${kind} is not a trigger`);
}
