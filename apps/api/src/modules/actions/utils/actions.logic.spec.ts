import { describe, expect, it } from 'vitest';
import { dedupeMemories, planRefresh, profileTitle, pullRequestNumber, sameMonthlySchedule, summariseJobs } from './actions.logic';

const now = new Date('2026-01-31T00:00:00.000Z');
const job = (id: string, state: string, createdAt: string, title = 'work') => ({ id, state, title, createdAt });

describe('project health math', () => {
    it('counts only decided terminal jobs in the 30-day rate, and live jobs as active', () => {
        const jobs = [
            job('1', 'SUCCEEDED', '2026-01-20T00:00:00.000Z', 'newest'),
            job('2', 'FAILED', '2026-01-19T00:00:00.000Z'),
            job('3', 'SUCCEEDED', '2026-01-18T00:00:00.000Z'),
            job('4', 'CANCELLED', '2026-01-17T00:00:00.000Z'),
            job('5', 'TIMED_OUT', '2026-01-16T00:00:00.000Z'),
            job('6', 'RUNNING', '2026-01-15T00:00:00.000Z'),
            job('7', 'QUEUED', '2026-01-14T00:00:00.000Z'),
            job('8', 'SUCCEEDED', '2025-11-01T00:00:00.000Z'),
        ];
        const result = summariseJobs(jobs, now);
        expect(result.successRate30d).toBeCloseTo(2 / 4);
        expect(result.jobs30d).toBe(4);
        expect(result.activeJobs).toBe(2);
        expect(result.lastJob?.id).toBe('1');
    });

    it('is honest when nothing finished: null rate, not zero', () => {
        expect(summariseJobs([job('1', 'RUNNING', '2026-01-20T00:00:00.000Z')], now)).toMatchObject({ successRate30d: null, jobs30d: 0, activeJobs: 1 });
        expect(summariseJobs([], now)).toMatchObject({ lastJob: null, successRate30d: null, jobs30d: 0, activeJobs: 0 });
    });
});

describe('refresh and memory dedupe planning', () => {
    const memory = (id: string, title: string, body: string, extra: Record<string, unknown> = {}) => ({ id, title, body, author: 'agent', updatedAt: '2026-01-01T00:00:00.000Z', ...extra });

    it('keeps the newest agent duplicate and the person’s copy', () => {
        const rows = [
            memory('old', 'Build commands', 'run bun install then bun test', { updatedAt: '2025-12-01T00:00:00.000Z' }),
            memory('new', 'Build commands', 'run bun install then bun test', { updatedAt: '2026-01-20T00:00:00.000Z' }),
            memory('person', 'Test commands', 'bun test', { author: 'user', updatedAt: '2025-01-01T00:00:00.000Z' }),
            memory('agent-twin', 'Test commands', 'bun test', { updatedAt: '2026-01-21T00:00:00.000Z' }),
        ];
        const result = dedupeMemories(rows);
        expect(result.removeIds.sort()).toEqual(['agent-twin', 'old']);
        expect(result.kept.map((row) => row.id).sort()).toEqual(['new', 'person']);
    });

    it('appends one What changed section when a profile exists, and creates it otherwise', () => {
        const append = planRefresh({ repository: 'acme/app', page: { title: profileTitle('acme/app'), body: '# Profile\nold facts' }, memories: [memory('1', 'Build', 'bun test')] });
        expect(append).toMatchObject({ mode: 'append', title: 'Repository profile: acme/app' });
        expect(append.addendum).toContain('## What changed');
        expect(append.addendum).toContain('mode "append"');
        expect(append.addendum).toContain('Build');

        const create = planRefresh({ repository: 'acme/app', page: null, memories: [] });
        expect(create.mode).toBe('create');
        expect(create.addendum).toContain('No profile page exists yet');
    });
});

describe('pull request scope', () => {
    it('accepts numbers, refs and links for this repository only', () => {
        expect(pullRequestNumber('12', 'acme/app')).toEqual({ number: 12 });
        expect(pullRequestNumber('acme/app#12', 'acme/app')).toEqual({ number: 12 });
        expect(pullRequestNumber('https://github.com/acme/app/pull/12', 'acme/app')).toEqual({ number: 12 });
        expect(pullRequestNumber('acme/other#12', 'acme/app')).toMatchObject({ error: expect.stringContaining('outside') });
        expect(pullRequestNumber('https://github.com/acme/other/pull/12', 'acme/app')).toMatchObject({ error: expect.stringContaining('outside') });
        expect(pullRequestNumber('', 'acme/app')).toMatchObject({ error: expect.any(String) });
    });
});

describe('monthly schedule reuse', () => {
    it('matches the same playbook, project, repository and variables', () => {
        const input = { playbookId: 'pb-1', scope: 'github:acme/app', repository: 'acme/app' };
        expect(sameMonthlySchedule({ playbookId: 'pb-1', scope: 'github:acme/app', repository: 'acme/app', variables: { repository: 'acme/app' } }, input)).toBe(true);
        expect(sameMonthlySchedule({ playbookId: 'pb-1', scope: 'github:acme/app', repository: 'acme/other', variables: { repository: 'acme/other' } }, input)).toBe(false);
    });
});
