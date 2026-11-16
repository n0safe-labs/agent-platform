import { describe, expect, it } from 'vitest';
import type { InboxItem, NotificationEntry } from '@agent-platform/api-contracts/modules/notifications';
import type { DigestSource } from './notifications.digest';
import { mergeInbox } from './notifications.inbox';
import { DEFAULT_PREFERENCES, normalizePreferences } from './notifications.preferences';

const entry = (kind: NotificationEntry['kind'], id: string, at: string, actor: string | null = null): NotificationEntry => ({
    id: `${kind}:${id}`,
    kind,
    title: `${kind} ${id}`,
    detail: '',
    at,
    link: `/jobs/${id}`,
    jobId: id,
    actor,
});

const source = (project: string, item: NotificationEntry): DigestSource => ({ project, entry: item });

describe('inbox merge', () => {
    const now = new Date('2026-06-01T12:00:00.000Z');
    const preferences = normalizePreferences(DEFAULT_PREFERENCES);

    it('adds new events unread, skips duplicates and sorts newest first', () => {
        const existing: InboxItem[] = [{ ...entry('failure', 'old', '2026-06-01T08:00:00.000Z'), project: 'acme/app', readAt: null }];
        const merged = mergeInbox({
            items: existing,
            events: [source('acme/app', entry('failure', 'old', '2026-06-01T08:00:00.000Z')), source('acme/app', entry('failure', 'new', '2026-06-01T11:00:00.000Z'))],
            preferences,
            login: 'alice',
            now,
        });
        expect(merged.added).toBe(1);
        expect(merged.items.map((item) => item.id)).toEqual(['failure:new', 'failure:old']);
        expect(merged.items[0]).toMatchObject({ readAt: null, project: 'acme/app' });
    });

    it('only gives a mention to the person named in it, and honours the event switches', () => {
        const merged = mergeInbox({
            items: [],
            events: [source('acme/app', entry('mention', 'm1', '2026-06-01T10:00:00.000Z', 'bob')), source('acme/app', entry('failure', 'j1', '2026-06-01T09:00:00.000Z'))],
            preferences: normalizePreferences({ events: { mentions: true, jobFailed: false } }),
            login: 'alice',
            now,
        });
        expect(merged.items).toEqual([]);

        const forBob = mergeInbox({ items: [], events: [source('acme/app', entry('mention', 'm1', '2026-06-01T10:00:00.000Z', 'bob'))], preferences, login: 'bob', now });
        expect(forBob.items.map((item) => item.id)).toEqual(['mention:m1']);
    });

    it('marks a resolved approval read instead of leaving a badge nothing can clear', () => {
        const existing: InboxItem[] = [{ ...entry('approval', 'a1', '2026-06-01T10:00:00.000Z'), project: 'acme/app', readAt: null }];
        const merged = mergeInbox({ items: existing, events: [], preferences, login: 'alice', now });
        expect(merged.resolved).toBe(1);
        expect(merged.items[0]!.readAt).toBe(now.toISOString());
    });
});
