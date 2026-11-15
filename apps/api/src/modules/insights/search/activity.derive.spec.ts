import { describe, expect, it } from 'vitest';
import { deriveActivity, type ActivitySources } from './activity.derive';

const now = Date.parse('2026-06-01T12:00:00.000Z');

const sources = (): ActivitySources => ({
    failedJobs: [{ id: 'j1', title: 'Fix the build', repository: 'acme/app', failure: 'tests failed', at: '2026-06-01T11:00:00.000Z' }],
    workflows: [
        { id: 'w1', name: 'Release', status: 'paused', scope: 'acme:app', failure: null, at: '2026-06-01T10:00:00.000Z' },
        { id: 'w2', name: 'Review', status: 'failed', scope: 'acme:app', failure: 'step lint failed', at: '2026-06-01T09:00:00.000Z' },
    ],
    approvals: [{ id: 'a1', title: 'Agent request waiting: secret', detail: 'acme:app', link: '/requests', at: '2026-06-01T11:30:00.000Z' }],
    schedules: [{ id: 's1', name: 'Nightly audit', scope: 'acme:app', at: '2026-05-31T12:00:00.000Z' }],
});

describe('deriveActivity', () => {
    it('derives one newest-first list with a link and an age for each kind', () => {
        const result = deriveActivity(sources(), now);
        expect(result.notifications.map((entry) => entry.id)).toEqual(['approval:a1', 'failed-job:j1', 'workflow:w1', 'workflow:w2', 'schedule:s1']);
        expect(result.notifications[0]).toMatchObject({ kind: 'approval', link: '/requests', ageSeconds: 1800 });
        expect(result.notifications[1]).toMatchObject({ kind: 'failed-job', link: '/jobs/j1', ageSeconds: 3600 });
        expect(result.notifications[2]).toMatchObject({ kind: 'workflow', link: '/workflow-runs' });
        expect(result.notifications[4]).toMatchObject({ kind: 'schedule', link: '/schedules', ageSeconds: 86_400 });
    });

    it('counts every row before the display limit', () => {
        const result = deriveActivity(sources(), now, 2);
        expect(result.notifications).toHaveLength(2);
        expect(result.total).toBe(5);
        expect(result.counts).toEqual({ 'failed-job': 1, workflow: 2, approval: 1, schedule: 1 });
    });

    it('files a workflow waiting for approval under approvals', () => {
        const result = deriveActivity(
            { failedJobs: [], workflows: [{ id: 'w3', name: 'Release', status: 'waiting-approval', scope: 'acme:app', failure: null, at: '2026-06-01T11:00:00.000Z' }], approvals: [], schedules: [] },
            now,
        );
        expect(result.notifications[0]).toMatchObject({ kind: 'approval', title: 'Workflow waiting for approval: Release', link: '/workflow-runs' });
        expect(result.counts).toEqual({ 'failed-job': 0, workflow: 0, approval: 1, schedule: 0 });
    });

    it('never reports a negative age', () => {
        const result = deriveActivity(
            { failedJobs: [{ id: 'j1', title: 'x', repository: 'a/b', failure: null, at: '2026-06-02T12:00:00.000Z' }], workflows: [], approvals: [], schedules: [] },
            now,
        );
        expect(result.notifications[0]!.ageSeconds).toBe(0);
    });
});
