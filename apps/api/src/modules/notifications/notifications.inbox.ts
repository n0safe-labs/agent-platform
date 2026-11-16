import type { InboxItem, NotificationPreferences } from '@agent-platform/api-contracts/modules/notifications';
import type { DigestSource } from './notifications.digest';
import { mentionTargets, wantsEvent } from './notifications.preferences';
import { MAX_INBOX_ITEMS } from './notifications.store';

/**
 * Fold the current source events into a person's stored inbox. New events are unread; mentions only reach the actor;
 * approvals and schedules that are no longer pending are marked read so a badge can clear. Pure, so the merge is testable
 * without a database.
 */
export function mergeInbox(input: {
    items: readonly InboxItem[];
    events: readonly DigestSource[];
    preferences: NotificationPreferences;
    login: string;
    now: Date;
}): { items: InboxItem[]; added: number; resolved: number } {
    const byId = new Map(input.items.map((item) => [item.id, item]));
    const current = new Set(input.events.map(({ entry }) => entry.id));
    let added = 0;
    for (const { project, entry } of input.events) {
        if (!wantsEvent(input.preferences, entry.kind)) continue;
        if (entry.kind === 'mention' && !mentionTargets(entry, input.login)) continue;
        if (byId.has(entry.id)) continue;
        byId.set(entry.id, { ...entry, project, readAt: null });
        added += 1;
    }
    let resolved = 0;
    const at = input.now.toISOString();
    for (const item of byId.values()) {
        if (item.readAt) continue;
        if ((item.kind === 'approval' || item.kind === 'schedule') && !current.has(item.id)) {
            item.readAt = at;
            resolved += 1;
        }
    }
    const items = [...byId.values()].sort((left, right) => Date.parse(right.at) - Date.parse(left.at)).slice(0, MAX_INBOX_ITEMS);
    return { items, added, resolved };
}
