import { describe, expect, it, vi } from 'vitest';
import type { AgentScheduleRow } from '@/config/drizzle/schema';
import { copyName, previewCron, scheduleRunView, scheduleView, SchedulesService } from './schedules.service';

const base: AgentScheduleRow = {
    id: 'a', name: 'Weekdays', scope: 'github:acme/app', repository: null, cron: '0 9 * * 1-5', timezone: 'Europe/Paris', mode: 'test', target: { type: 'task' },
    instruction: null, environment: 'staging', playbookId: null, variables: {}, enabled: true, overlap: 'skip', nextRunAt: new Date('2024-05-02T07:00:00Z'),
    lastRunAt: null, lastJobId: null, lastStatus: 'weird', runCount: 3, createdBy: 'admin', createdAt: new Date('2024-05-01T00:00:00Z'), updatedAt: new Date('2024-05-01T00:00:00Z'),
};

describe('contract shaping', () => {
    it('shapes a schedule with the cron in words and ISO dates', () => {
        const view = scheduleView(base);
        expect(view).toMatchObject({ cronText: 'Every weekday at 09:00', nextRunAt: '2024-05-02T07:00:00.000Z', lastRunAt: null, lastStatus: null, overlap: 'skip', runCount: 3 });
    });

    it('shapes a run', () => {
        expect(scheduleRunView({ id: 'r', scheduleId: 'a', jobId: null, at: new Date('2024-05-01T00:00:00Z'), status: 'skipped', message: 'x' })).toEqual({ id: 'r', scheduleId: 'a', jobId: null, at: '2024-05-01T00:00:00.000Z', status: 'skipped', message: 'x' });
    });

    it('previews a valid cron with five runs and an invalid one with the reason', () => {
        const ok = previewCron('0 9 * * *', 'UTC', new Date('2024-05-01T10:00:00Z'));
        expect(ok).toMatchObject({ valid: true, error: null, description: 'Every day at 09:00' });
        expect(ok.next).toHaveLength(5);
        const bad = previewCron('* * * * *', 'UTC');
        expect(bad).toMatchObject({ valid: false, next: [] });
        expect(bad.error).toContain('minimum');
    });
});

describe('SchedulesService', () => {
    function build(row: AgentScheduleRow | null = base) {
        const repository = {
            get: vi.fn(async () => row),
            update: vi.fn(async (_id: string, patch: Partial<AgentScheduleRow>) => ({ ...row, ...patch })),
            insert: vi.fn(async (values: Partial<AgentScheduleRow>) => ({ ...base, ...values })),
        };
        return { service: new SchedulesService(repository as never, {} as never), repository };
    }

    it('recomputes next_run_at when the cron changes', async () => {
        const b = build();
        await b.service.update('a', { cron: '30 6 * * *' });
        expect(b.repository.update.mock.calls[0][1].nextRunAt).toBeInstanceOf(Date);
        expect(b.repository.update.mock.calls[0][1].cron).toBe('30 6 * * *');
    });

    it('keeps next_run_at when only the name changes, clears it when paused', async () => {
        const b = build();
        await b.service.update('a', { name: 'Renamed' });
        expect('nextRunAt' in b.repository.update.mock.calls[0][1]).toBe(false);
        await b.service.update('a', { enabled: false });
        expect(b.repository.update.mock.calls[1][1].nextRunAt).toBeNull();
    });

    it('rejects a schedule more frequent than every 5 minutes', async () => {
        const b = build();
        await expect(b.service.update('a', { cron: '*/2 * * * *' })).rejects.toThrow(/minimum/);
        await expect(b.service.create({ name: 'x', scope: 'github:a/b', cron: '* * * * *', timezone: 'UTC', mode: 'review', target: { type: 'task' }, variables: {}, enabled: true, overlap: 'skip' }, 'admin')).rejects.toThrow(/minimum/);
    });

    it('requires a project or repository on create', async () => {
        const b = build();
        await expect(b.service.create({ name: 'x', cron: '0 9 * * *', timezone: 'UTC', mode: 'review', target: { type: 'task' }, variables: {}, enabled: true, overlap: 'skip' }, 'admin')).rejects.toThrow(/project or a repository/);
    });

    it('copies a schedule paused, with every setting and a “copy” name', async () => {
        const b = build();
        const view = await b.service.duplicate('a', 'admin');
        expect(b.repository.insert.mock.calls[0][0]).toMatchObject({
            name: 'Weekdays copy', scope: 'github:acme/app', repository: null, cron: '0 9 * * 1-5', timezone: 'Europe/Paris', mode: 'test',
            target: { type: 'task' }, environment: 'staging', variables: {}, enabled: false, overlap: 'skip', nextRunAt: null, createdBy: 'admin',
        });
        expect(view).toMatchObject({ name: 'Weekdays copy', enabled: false, nextRunAt: null });
    });

    it('refuses to duplicate an unknown schedule', async () => {
        const b = build(null);
        await expect(b.service.duplicate('missing', 'admin')).rejects.toThrow('Schedule not found');
        expect(b.repository.insert).not.toHaveBeenCalled();
    });

    it('keeps the copy name within the length limit', () => {
        expect(copyName('Weekly dependency review')).toBe('Weekly dependency review copy');
        expect(copyName('x'.repeat(120))).toHaveLength(120);
        expect(copyName('x'.repeat(120))).toMatch(/ copy$/);
    });
});
