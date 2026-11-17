import { describe, expect, it } from 'vitest';
import { PALETTE_PAGES } from './command-palette';

const page = (id: string) => PALETTE_PAGES.find((entry) => entry.id === id);

describe('PALETTE_PAGES', () => {
    it('navigates the tool catalogue to its own page', () => {
        const entry = page('tool-catalog');
        expect(entry?.to).toBe('/tool-catalog');
        expect(entry?.label).toBe('Tool catalogue');
        expect(entry?.keywords).toEqual(expect.arrayContaining(['tools', 'permissions']));
    });

    it('navigates compare jobs to the comparison page', () => {
        const entry = page('job-compare');
        expect(entry?.to).toBe('/job-compare');
        expect(entry?.keywords).toEqual(expect.arrayContaining(['diff', 'two runs']));
    });

    it('navigates workflow runs to the runs page', () => {
        const entry = page('workflow-runs');
        expect(entry?.to).toBe('/workflow-runs');
        expect(entry?.keywords).toEqual(expect.arrayContaining(['workflows', 'executions']));
    });

    it('navigates project notes to the knowledge page', () => {
        const entry = page('project-notes');
        expect(entry?.to).toBe('/knowledge');
        expect(entry?.keywords).toEqual(expect.arrayContaining(['notes', 'wiki', 'pages']));
    });

    it('keeps the existing destinations', () => {
        expect(PALETTE_PAGES.filter((entry) => ['jobs', 'chat', 'settings'].includes(entry.id)).map((entry) => entry.to)).toEqual(['/', '/chat', '/settings']);
    });

    it('sends the notifications entry to the notification centre and keeps the activity feed', () => {
        expect(page('notifications')?.to).toBe('/notifications');
        expect(page('notifications')?.keywords).toEqual(expect.arrayContaining(['unread', 'mentions']));
        expect(page('activity-feed')?.to).toBe('/activity');
    });
});
