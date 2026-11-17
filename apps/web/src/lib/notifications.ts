/**
 * The notification centre's pure parts: per-kind labels, unread/kind filtering, day grouping and a truthful target.
 * Pure so the list rules are tested without a server.
 */

import type { InboxItem, NotificationKind } from '@agent-platform/api-contracts/modules/notifications';

export const NOTIFICATION_KIND: Record<NotificationKind, { label: string; plural: string }> = {
    approval: { label: 'Approval', plural: 'Approvals' },
    failure: { label: 'Failure', plural: 'Failures' },
    review: { label: 'Review', plural: 'Reviews' },
    schedule: { label: 'Schedule', plural: 'Schedules' },
    mention: { label: 'Mention', plural: 'Mentions' },
    digest: { label: 'Digest', plural: 'Digests' },
};

export const NOTIFICATION_KINDS = Object.keys(NOTIFICATION_KIND) as NotificationKind[];

export interface NotificationFilter {
    unreadOnly: boolean;
    kind: NotificationKind | 'all';
}

export const isUnread = (item: Pick<InboxItem, 'readAt'>): boolean => item.readAt === null;

/** Newest first; unread and read stay in one timeline, like the server returns them. */
export function sortNotifications<T extends Pick<InboxItem, 'at'>>(items: readonly T[]): T[] {
    return [...items].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}

export function filterNotifications<T extends Pick<InboxItem, 'kind' | 'readAt'>>(items: readonly T[], filter: NotificationFilter): T[] {
    return items.filter((item) => (filter.kind === 'all' || item.kind === filter.kind) && (!filter.unreadOnly || isUnread(item)));
}

export type NotificationGroupId = 'today' | 'yesterday' | 'this-week' | 'earlier';

export interface NotificationGroup<T> {
    id: NotificationGroupId;
    label: string;
    items: T[];
}

const GROUP_LABEL: Record<NotificationGroupId, string> = {
    today: 'Today',
    yesterday: 'Yesterday',
    'this-week': 'This week',
    earlier: 'Earlier',
};

// ponytail: day boundaries use the browser's local clock, not a timezone setting. Upgrade path: a stored timezone if people cross zones.
const startOfDay = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Split into Today / Yesterday / This week / Earlier. Groups with no items are omitted, order is fixed. */
export function groupNotifications<T extends Pick<InboxItem, 'at'>>(items: readonly T[], now: Date = new Date()): NotificationGroup<T>[] {
    const today = startOfDay(now);
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
    const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
    const buckets: Record<NotificationGroupId, T[]> = { today: [], yesterday: [], 'this-week': [], earlier: [] };
    for (const item of items) {
        const at = Date.parse(item.at);
        const id: NotificationGroupId = Number.isNaN(at) || at < week ? 'earlier' : at < yesterday ? 'this-week' : at < today ? 'yesterday' : 'today';
        buckets[id].push(item);
    }
    return (Object.keys(buckets) as NotificationGroupId[])
        .filter((id) => buckets[id].length > 0)
        .map((id) => ({ id, label: GROUP_LABEL[id], items: buckets[id] }));
}

/** A link the dashboard may open, or null when the notification has no target. Never invented. */
export interface NotificationTarget {
    href: string;
    external: boolean;
}

export function notificationTarget(item: Pick<InboxItem, 'link'>): NotificationTarget | null {
    const link = item.link.trim();
    if (!link || link.startsWith('//')) return null;
    if (/^https?:\/\//i.test(link)) return { href: link, external: true };
    if (link.startsWith('/')) return { href: link, external: false };
    return null;
}
