import { describe, expect, it, vi } from 'vitest';
import type { AgentScheduleRow } from '@/config/drizzle/schema';
import { ScheduleRunnerService, nextDue, splitScope } from './schedule-runner.service';
import type { ScheduleOutcome } from './schedules.repository';

const T0 = new Date('2024-05-01T08:59:50Z');
const DUE = new Date('2024-05-01T09:00:00Z');

function row(over: Partial<AgentScheduleRow> = {}): AgentScheduleRow {
    return {
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Nightly',
        scope: 'github:acme/app',
        repository: null,
        cron: '0 9 * * *',
        timezone: 'UTC',
        mode: 'review',
        target: { type: 'task' },
        instruction: 'Look at dependencies',
        environment: null,
        playbookId: null,
        variables: {},
        enabled: true,
        overlap: 'skip',
        nextRunAt: DUE,
        lastRunAt: null,
        lastJobId: null,
        lastStatus: null,
        runCount: 0,
        createdBy: 'admin',
        createdAt: T0,
        updatedAt: T0,
        ...over,
    };
}

/** An in-memory repository with the same compare-and-set claim as the SQL one. */
function fakeRepository(rows: AgentScheduleRow[]) {
    const runs: Array<{ id: string; outcome: ScheduleOutcome }> = [];
    return {
        rows,
        runs,
        listDue: vi.fn(async (now: Date) => rows.filter((r) => r.enabled && r.nextRunAt && r.nextRunAt <= now).map((r) => ({ ...r }))),
        listMissingNext: vi.fn(async () => rows.filter((r) => r.enabled && !r.nextRunAt).map((r) => ({ ...r }))),
        claim: vi.fn(async (id: string, expected: Date, next: Date | null) => {
            const found = rows.find((r) => r.id === id);
            if (!found || !found.nextRunAt || found.nextRunAt.getTime() !== expected.getTime()) return null;
            found.nextRunAt = next;
            return { ...found };
        }),
        update: vi.fn(async (id: string, patch: Partial<AgentScheduleRow>) => {
            const found = rows.find((r) => r.id === id)!;
            Object.assign(found, patch);
            return { ...found };
        }),
        recordRun: vi.fn(async (id: string, outcome: ScheduleOutcome) => {
            runs.push({ id, outcome });
            const found = rows.find((r) => r.id === id)!;
            found.lastStatus = outcome.status;
            found.lastRunAt = outcome.at;
            if (outcome.jobId) found.lastJobId = outcome.jobId;
            if (outcome.status === 'started') found.runCount += 1;
        }),
    };
}

function build(rows: AgentScheduleRow[], now = DUE) {
    const repository = fakeRepository(rows);
    const reviews = { request: vi.fn(async () => ({ job: { id: '22222222-2222-2222-2222-222222222222' }, created: true })) };
    const jobs = { findById: vi.fn(async (): Promise<{ state: string } | null> => null) };
    const runner = new ScheduleRunnerService(repository as never, reviews as never, jobs as never, {} as never);
    runner.now = () => now;
    return { runner, repository, reviews, jobs };
}

describe('ScheduleRunnerService.tick', () => {
    it('runs a due schedule through ReviewsService with the schedule actor and moves next_run_at', async () => {
        const b = build([row()]);
        await b.runner.tick();
        expect(b.reviews.request).toHaveBeenCalledTimes(1);
        const calls = b.reviews.request.mock.calls as unknown as Array<[Record<string, unknown>, string]>;
        expect(calls[0][0]).toMatchObject({ platform: 'github', scope: 'acme/app', mode: 'review', target: { type: 'task' }, instruction: 'Look at dependencies' });
        expect(calls[0][1]).toBe('schedule:Nightly');
        expect(b.repository.rows[0].nextRunAt?.toISOString()).toBe('2024-05-02T09:00:00.000Z');
        expect(b.repository.runs[0].outcome).toMatchObject({ status: 'started', jobId: '22222222-2222-2222-2222-222222222222' });
        expect(b.repository.rows[0].runCount).toBe(1);
    });

    it('does not run schedules that are not due or are paused', async () => {
        const b = build([row({ nextRunAt: new Date('2024-05-01T09:00:01Z') }), row({ id: '3', enabled: false })]);
        await b.runner.tick();
        expect(b.reviews.request).not.toHaveBeenCalled();
    });

    it('runs a slot once when two replicas race for it', async () => {
        const shared = [row()];
        const a = build(shared);
        const c = build(shared);
        // Both replicas read the due row before either claims it.
        const stale = [{ ...shared[0] }];
        a.repository.listDue.mockResolvedValue(stale);
        c.repository.listDue.mockResolvedValue(stale);
        // Share one claim implementation (the "database").
        c.repository.claim = a.repository.claim;
        await Promise.all([a.runner.tick(), c.runner.tick()]);
        expect(a.reviews.request.mock.calls.length + c.reviews.request.mock.calls.length).toBe(1);
    });

    it('skips when the previous job is still running, and runs when it is finished', async () => {
        const b = build([row({ lastJobId: '33333333-3333-3333-3333-333333333333' })]);
        b.jobs.findById.mockResolvedValue({ state: 'RUNNING' });
        await b.runner.tick();
        expect(b.reviews.request).not.toHaveBeenCalled();
        expect(b.repository.runs[0].outcome.status).toBe('skipped');
        expect(b.repository.rows[0].nextRunAt?.toISOString()).toBe('2024-05-02T09:00:00.000Z');
        expect(b.repository.rows[0].runCount).toBe(0);

        const done = build([row({ lastJobId: '33333333-3333-3333-3333-333333333333' })]);
        done.jobs.findById.mockResolvedValue({ state: 'SUCCEEDED' });
        await done.runner.tick();
        expect(done.reviews.request).toHaveBeenCalledTimes(1);
    });

    it('allows overlap when the policy says so', async () => {
        const b = build([row({ overlap: 'allow', lastJobId: '33333333-3333-3333-3333-333333333333' })]);
        b.jobs.findById.mockResolvedValue({ state: 'RUNNING' });
        await b.runner.tick();
        expect(b.reviews.request).toHaveBeenCalledTimes(1);
    });

    it('runs once after downtime and schedules the next slot from now (no backlog)', async () => {
        const b = build([row({ nextRunAt: new Date('2024-04-25T09:00:00Z') })], new Date('2024-05-01T12:00:00Z'));
        await b.runner.tick();
        await b.runner.tick();
        expect(b.reviews.request).toHaveBeenCalledTimes(1);
        expect(b.repository.rows[0].nextRunAt?.toISOString()).toBe('2024-05-02T09:00:00.000Z');
    });

    it('records a failure with the message and keeps going with the next schedule', async () => {
        const b = build([row({ id: 'a', name: 'First' }), row({ id: 'b', name: 'Second' })]);
        b.reviews.request.mockRejectedValueOnce(new Error('No project is bound to acme/app'));
        await b.runner.tick();
        expect(b.repository.runs.map((r) => r.outcome.status)).toEqual(['failed', 'started']);
        expect(b.repository.runs[0].outcome.message).toContain('No project is bound');
        expect(b.repository.rows[0].nextRunAt?.toISOString()).toBe('2024-05-02T09:00:00.000Z');
    });

    it('does not re-enter while a tick is running', async () => {
        const b = build([row()]);
        let release!: () => void;
        b.reviews.request.mockImplementation(() => new Promise((resolve) => (release = () => resolve({ job: { id: '22222222-2222-2222-2222-222222222222' }, created: true }))));
        const first = b.runner.tick();
        await new Promise((r) => setTimeout(r, 5));
        await b.runner.tick();
        expect(b.repository.listDue).toHaveBeenCalledTimes(1);
        release();
        await first;
    });

    it('records "playbooks are not available" when a playbook is linked but the service is absent', async () => {
        const b = build([row({ playbookId: '44444444-4444-4444-4444-444444444444' })]);
        await b.runner.tick();
        expect(b.repository.runs[0].outcome).toMatchObject({ status: 'failed', message: 'playbooks are not available' });
    });

    it('runs a linked playbook with its variables and the schedule actor', async () => {
        const b = build([row({ playbookId: '44444444-4444-4444-4444-444444444444', variables: { env: 'staging' } })]);
        const run = vi.fn(async () => ({ jobId: '55555555-5555-5555-5555-555555555555' }));
        b.runner.playbooks = () => ({ run });
        await b.runner.tick();
        expect(run).toHaveBeenCalledWith({ playbookId: '44444444-4444-4444-4444-444444444444', variables: { env: 'staging' }, actor: 'schedule:Nightly' });
        expect(b.reviews.request).not.toHaveBeenCalled();
        expect(b.repository.runs[0].outcome).toMatchObject({ status: 'started', jobId: '55555555-5555-5555-5555-555555555555' });
    });
});

describe('runNow and start-up', () => {
    it('runs immediately without moving next_run_at, even when the previous run is still going', async () => {
        const r = row({ lastJobId: '33333333-3333-3333-3333-333333333333', nextRunAt: new Date('2024-06-01T09:00:00Z') });
        const b = build([r]);
        b.jobs.findById.mockResolvedValue({ state: 'RUNNING' });
        const outcome = await b.runner.runNow(r);
        expect(outcome.status).toBe('started');
        expect(b.repository.claim).not.toHaveBeenCalled();
        expect(b.repository.rows[0].nextRunAt?.toISOString()).toBe('2024-06-01T09:00:00.000Z');
    });

    it('computes next_run_at for enabled schedules that lack it', async () => {
        const b = build([row({ nextRunAt: null })], new Date('2024-05-01T10:00:00Z'));
        await b.runner.fillMissing();
        expect(b.repository.rows[0].nextRunAt?.toISOString()).toBe('2024-05-02T09:00:00.000Z');
    });
});

describe('helpers', () => {
    it('splits a scope', () => {
        expect(splitScope('github:acme/app')).toEqual(['github', 'acme/app']);
        expect(splitScope('jira:PROJ')).toEqual(['jira', 'PROJ']);
        expect(splitScope('acme/app')).toEqual([undefined, 'acme/app']);
        expect(splitScope(null)).toEqual([undefined, undefined]);
    });

    it('nextDue is null for an invalid cron', () => {
        expect(nextDue({ cron: 'bad', timezone: 'UTC' }, new Date())).toBeNull();
    });
});
