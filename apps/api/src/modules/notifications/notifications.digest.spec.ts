import { describe, expect, it } from 'vitest';
import type { NotificationEntry } from '@agent-platform/api-contracts/modules/notifications';
import { digestContent, type DigestSource } from './notifications.digest';

const entry = (kind: NotificationEntry['kind'], id: string, at: string, title = `A ${kind}`, actor: string | null = null): NotificationEntry => ({
    id: `${kind}:${id}`,
    kind,
    title,
    detail: '',
    at,
    link: `/jobs/${id}`,
    jobId: id,
    actor,
});

const sources: DigestSource[] = [
    { project: 'acme/app', entry: entry('approval', 'a1', '2026-06-01T11:00:00.000Z', 'Waiting for approval: secret') },
    { project: 'acme/app', entry: entry('failure', 'j1', '2026-06-01T10:00:00.000Z', 'Job failed: Fix the build') },
    { project: 'acme/lib', entry: entry('review', 'r1', '2026-06-01T09:00:00.000Z', 'Review finished: PR #4') },
    { project: 'acme/lib', entry: entry('schedule', 's1', '2026-06-01T08:00:00.000Z', 'Schedule overdue: Nightly audit') },
    { project: 'acme/app', entry: entry('mention', 'm1', '2026-06-01T07:00:00.000Z', 'Mentioned the agent: #9') },
];

describe('digest content', () => {
    it('counts the four digest kinds and leaves mentions out', () => {
        const content = digestContent({ user: 'alice', frequency: 'daily', windowHours: 24, sources, generatedAt: new Date('2026-06-01T12:00:00.000Z') });
        expect(content.counts).toEqual({ approvals: 1, failures: 1, reviews: 1, schedules: 1 });
        expect(content.sections.map((section) => section.kind)).toEqual(['approval', 'failure', 'review', 'schedule']);
        expect(content.sections.flatMap((section) => section.entries).some((item) => item.kind === 'mention')).toBe(false);
        expect(content.title).toBe('Daily notification digest for alice: 4 items');
        expect(content.text).toContain('Waiting for approval (1)');
        expect(content.text).toContain('- acme/app · Waiting for approval: secret');
        expect(content.text).toContain('Jobs that failed (1)');
        expect(content.text).toContain('Reviews finished (1)');
        expect(content.text).toContain('Overdue schedules (1)');
        expect(content.text).toContain('Last 24 hours');
        expect(content.text).not.toContain('Mentioned the agent');
        expect(content.generatedAt).toBe('2026-06-01T12:00:00.000Z');
        expect(content.windowHours).toBe(24);
    });

    it('says so when nothing needs a look', () => {
        const content = digestContent({ user: 'bob', frequency: 'weekly', windowHours: 168, sources: [], generatedAt: new Date('2026-06-01T12:00:00.000Z') });
        expect(content.counts).toEqual({ approvals: 0, failures: 0, reviews: 0, schedules: 0 });
        expect(content.sections).toEqual([]);
        expect(content.title).toContain('nothing needs a look');
        expect(content.text).toContain('Nothing was waiting, failing, reviewed or overdue in the last 168 hours.');
    });

    it('orders entries newest first and caps a long section', () => {
        const many: DigestSource[] = Array.from({ length: 25 }, (_unused, index) => ({
            project: 'acme/app',
            entry: entry('failure', `j${index}`, new Date(Date.UTC(2026, 5, 1, 10, index)).toISOString(), `Failure ${index}`),
        }));
        const content = digestContent({ user: 'alice', frequency: 'daily', windowHours: 24, sources: many, generatedAt: new Date('2026-06-01T12:00:00.000Z') });
        expect(content.sections[0]!.entries).toHaveLength(25);
        expect(content.text).toContain('Failure 24');
        expect(content.text.indexOf('Failure 24')).toBeLessThan(content.text.indexOf('Failure 5'));
        expect(content.text).not.toContain('Failure 4\n');
        expect(content.text).toContain('…and 5 more');
    });

    it('redacts secret-shaped text before it reaches a chat or an e-mail', () => {
        const content = digestContent({
            user: 'alice',
            frequency: 'daily',
            windowHours: 24,
            sources: [{ project: 'acme/app', entry: entry('failure', 'x', '2026-06-01T10:00:00.000Z', 'Push failed with ghp_abcdefghijklmnopqrstuvwx') }],
            generatedAt: new Date('2026-06-01T12:00:00.000Z'),
        });
        expect(content.sections[0]!.entries[0]!.title).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
        expect(content.sections[0]!.entries[0]!.title).toContain('[redacted]');
        expect(content.text).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
        expect(content.text).toContain('[redacted]');
    });
});
