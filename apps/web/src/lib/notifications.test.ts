import { describe, expect, it } from 'vitest';
import type { InboxItem } from '@agent-platform/api-contracts/modules/notifications';
import { filterNotifications, groupNotifications, isUnread, notificationTarget, sortNotifications } from './notifications';

const item = (overrides: Partial<InboxItem> = {}): InboxItem => ({
    id: 'failure:j1',
    kind: 'failure',
    title: 'Job failed: acme/shop#7',
    detail: 'tests failed',
    at: '2026-06-01T10:00:00.000Z',
    link: '/jobs/j1',
    jobId: 'j1',
    actor: 'alice',
    project: 'acme/shop',
    readAt: null,
    ...overrides,
});

// A fixed local noon, so day buckets are not affected by when the suite runs.
const now = new Date(2026, 5, 10, 12, 0, 0);

describe('notification filtering', () => {
    const items = [
        item({ id: 'a', kind: 'failure', readAt: '2026-06-01T11:00:00.000Z' }),
        item({ id: 'b', kind: 'approval', readAt: null }),
        item({ id: 'c', kind: 'approval', readAt: null }),
    ];

    it('keeps everything by default', () => {
        expect(filterNotifications(items, { unreadOnly: false, kind: 'all' }).map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
    });

    it('filters to unread only, using the server read time', () => {
        expect(filterNotifications(items, { unreadOnly: true, kind: 'all' }).map((entry) => entry.id)).toEqual(['b', 'c']);
        expect(isUnread(items[0])).toBe(false);
        expect(isUnread(items[1])).toBe(true);
    });

    it('filters one kind and can combine it with unread only', () => {
        expect(filterNotifications(items, { unreadOnly: false, kind: 'approval' }).map((entry) => entry.id)).toEqual(['b', 'c']);
        expect(filterNotifications([item({ readAt: '2026-06-01T11:00:00.000Z' })], { unreadOnly: true, kind: 'failure' })).toEqual([]);
    });
});

describe('notification sorting and grouping', () => {
    it('sorts newest first without mutating the input', () => {
        const items = [item({ id: 'old', at: '2026-06-01T10:00:00.000Z' }), item({ id: 'new', at: '2026-06-09T10:00:00.000Z' })];
        expect(sortNotifications(items).map((entry) => entry.id)).toEqual(['new', 'old']);
        expect(items.map((entry) => entry.id)).toEqual(['old', 'new']);
    });

    it('groups into today, yesterday, this week and earlier', () => {
        const groups = groupNotifications([
            item({ id: 'today', at: new Date(2026, 5, 10, 9).toISOString() }),
            item({ id: 'yesterday', at: new Date(2026, 5, 9, 9).toISOString() }),
            item({ id: 'week', at: new Date(2026, 5, 5, 9).toISOString() }),
            item({ id: 'earlier', at: new Date(2026, 4, 1, 9).toISOString() }),
        ], now);
        expect(groups.map((group) => [group.id, group.items.map((entry) => entry.id)])).toEqual([
            ['today', ['today']],
            ['yesterday', ['yesterday']],
            ['this-week', ['week']],
            ['earlier', ['earlier']],
        ]);
    });

    it('omits empty groups and keeps an unparseable time in earlier', () => {
        expect(groupNotifications([], now)).toEqual([]);
        const groups = groupNotifications([item({ id: 'broken', at: 'not a date' })], now);
        expect(groups.map((group) => group.id)).toEqual(['earlier']);
    });

    it('keeps a late local time in its own local day', () => {
        const groups = groupNotifications([item({ at: new Date(2026, 5, 10, 23, 30).toISOString() })], now);
        expect(groups.map((group) => group.id)).toEqual(['today']);
    });
});

describe('notification targets', () => {
    it('opens a real internal link', () => {
        expect(notificationTarget(item({ link: '/jobs/j1' }))).toEqual({ href: '/jobs/j1', external: false });
    });

    it('opens an external link in a new tab', () => {
        expect(notificationTarget(item({ link: 'https://github.com/acme/shop/pull/7' }))).toEqual({ href: 'https://github.com/acme/shop/pull/7', external: true });
    });

    it('says there is no target instead of inventing one', () => {
        expect(notificationTarget(item({ link: '' }))).toBeNull();
        expect(notificationTarget(item({ link: '   ' }))).toBeNull();
        expect(notificationTarget(item({ link: 'jobs/j1' }))).toBeNull();
        expect(notificationTarget(item({ link: '//evil.example/jobs/j1' }))).toBeNull();
    });
});
