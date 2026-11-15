import { describe, expect, it } from 'vitest';
import { EXAMPLES, buildScheduleInput, cronToPreset, defaultPreset, emptyForm, exampleForm, filterSchedules, filterTimezones, groupSchedules, parseTime, parseVariables, presetToCron, relativeFuture, runStatusMeta, runsToCsv, scheduleToForm, splitScope, updateEnabledSequentially } from './schedules';
import type { Preset, ScheduleLike } from './schedules';

describe('presets and cron', () => {
    const presets: Preset[] = [
        { kind: 'hourly', minute: 15 },
        { kind: 'daily', hour: 2, minute: 30 },
        { kind: 'weekdays', hour: 9, minute: 0 },
        { kind: 'weekly', day: 0, hour: 18, minute: 5 },
        { kind: 'weekly', day: 1, hour: 9, minute: 0 },
        { kind: 'monthly', day: 28, hour: 23, minute: 59 },
    ];

    it('builds the cron expression', () => {
        expect(presetToCron({ kind: 'hourly', minute: 0 })).toBe('0 * * * *');
        expect(presetToCron({ kind: 'daily', hour: 9, minute: 30 })).toBe('30 9 * * *');
        expect(presetToCron({ kind: 'weekdays', hour: 9, minute: 0 })).toBe('0 9 * * 1-5');
        expect(presetToCron({ kind: 'weekly', day: 3, hour: 8, minute: 0 })).toBe('0 8 * * 3');
        expect(presetToCron({ kind: 'monthly', day: 1, hour: 0, minute: 0 })).toBe('0 0 1 * *');
    });

    it.each(presets)('round-trips %j', (preset) => {
        expect(cronToPreset(presetToCron(preset))).toEqual(preset);
    });

    it('round-trips the defaults', () => {
        for (const kind of ['hourly', 'daily', 'weekdays', 'weekly', 'monthly'] as const) {
            const preset = defaultPreset(kind);
            expect(cronToPreset(presetToCron(preset))).toEqual(preset);
        }
    });

    it.each(['*/10 * * * *', '0 9,17 * * *', '0 9 * 3 *', '0 9 1 * MON', '@daily', '0 9 * *', '0 25 * * *', '0 9 * * 1,3', '0 9 1 * 1'])('leaves %j to the advanced field', (cron) => {
        expect(cronToPreset(cron)).toBeNull();
    });

    it('parses times', () => {
        expect(parseTime('09:30')).toEqual({ hour: 9, minute: 30 });
        expect(parseTime('9:05')).toEqual({ hour: 9, minute: 5 });
        expect(parseTime('24:00')).toBeNull();
        expect(parseTime('nine')).toBeNull();
    });
});

describe('words and grouping', () => {
    const now = Date.parse('2024-05-01T10:00:00Z');
    it('says when a run is due', () => {
        expect(relativeFuture('2024-05-01T10:00:10Z', now)).toBe('now');
        expect(relativeFuture('2024-05-01T10:20:00Z', now)).toBe('in 20m');
        expect(relativeFuture('2024-05-01T15:00:00Z', now)).toBe('in 5h');
        expect(relativeFuture('2024-05-05T10:00:00Z', now)).toBe('in 4d');
        expect(relativeFuture(null, now)).toBe('—');
    });

    it('labels the last result', () => {
        expect(runStatusMeta('failed').tone).toBe('err');
        expect(runStatusMeta('skipped').tone).toBe('warn');
        expect(runStatusMeta(null).label).toBe('Never run');
    });

    it('groups active and paused', () => {
        expect(groupSchedules([{ enabled: true, n: 1 }, { enabled: false, n: 2 }])).toEqual({ active: [{ enabled: true, n: 1 }], paused: [{ enabled: false, n: 2 }] });
    });

    it('filters timezones', () => {
        const zones = ['Europe/Paris', 'America/New_York', 'Asia/Tokyo'];
        expect(filterTimezones(zones, 'new york')).toEqual(['America/New_York']);
        expect(filterTimezones(zones, '')).toEqual(zones);
    });
});

describe('filters, bulk updates and CSV', () => {
    const schedules = [
        { id: '1', name: 'Weekly dependency review', scope: 'github:acme/app', repository: null, cronText: 'Every Monday at 09:00', mode: 'review' as const, enabled: true },
        { id: '2', name: 'Nightly smoke', scope: 'github:acme/api', repository: null, cronText: 'Every day at 02:00', mode: 'test' as const, enabled: false },
        { id: '3', name: 'Stale pull requests', scope: null, repository: 'jira:PROJ', cronText: 'Every Monday at 08:30', mode: 'investigate' as const, enabled: true },
    ];
    const all = { query: '', enabled: 'all' as const, mode: 'all' as const, project: 'all' };

    it('searches names, projects, repositories and the cron in words', () => {
        expect(filterSchedules(schedules, { ...all, query: 'dependency' }).map((entry) => entry.id)).toEqual(['1']);
        expect(filterSchedules(schedules, { ...all, query: 'acme/api' }).map((entry) => entry.id)).toEqual(['2']);
        expect(filterSchedules(schedules, { ...all, query: 'proj' }).map((entry) => entry.id)).toEqual(['3']);
        expect(filterSchedules(schedules, { ...all, query: 'monday' }).map((entry) => entry.id)).toEqual(['1', '3']);
        expect(filterSchedules(schedules, { ...all, query: '  ' })).toEqual(schedules);
    });

    it('combines the enabled, mode and project filters', () => {
        expect(filterSchedules(schedules, { ...all, enabled: 'active' }).map((entry) => entry.id)).toEqual(['1', '3']);
        expect(filterSchedules(schedules, { ...all, enabled: 'paused' }).map((entry) => entry.id)).toEqual(['2']);
        expect(filterSchedules(schedules, { ...all, mode: 'test' }).map((entry) => entry.id)).toEqual(['2']);
        expect(filterSchedules(schedules, { ...all, project: 'github:acme/app' }).map((entry) => entry.id)).toEqual(['1']);
        expect(filterSchedules(schedules, { ...all, enabled: 'active', mode: 'review', query: 'acme' }).map((entry) => entry.id)).toEqual(['1']);
    });

    it('updates sequentially and reports each refusal', async () => {
        const calls: string[] = [];
        const result = await updateEnabledSequentially(schedules, false, async (id, enabled) => {
            calls.push(`${id}:${enabled}`);
            if (id === '2') throw new Error('not allowed');
        });
        expect(calls).toEqual(['1:false', '2:false', '3:false']);
        expect(result).toEqual({ updated: 2, failures: [{ name: 'Nightly smoke', error: 'not allowed' }] });
    });

    it('exports the run history as quoted CSV', () => {
        const csv = runsToCsv([
            { at: '2024-05-01T00:00:00.000Z', status: 'started', jobId: 'job-1', message: 'Started, "all good"' },
            { at: '2024-04-30T00:00:00.000Z', status: 'skipped', jobId: null, message: '=HYPERLINK("x")' },
        ]);
        expect(csv.split('\n')[0]).toBe('"timestamp","status","jobId","message"');
        expect(csv).toContain('"2024-05-01T00:00:00.000Z","started","job-1","Started, ""all good"""');
        expect(csv).toContain('"2024-04-30T00:00:00.000Z","skipped","","\'=HYPERLINK(""x"")"');
    });
});

describe('the form', () => {
    const filled = () => ({ ...emptyForm('Europe/Paris'), name: 'Nightly', place: { platform: 'github', id: 'acme/app' }, kind: 'task' as const, instruction: 'Smoke test it', mode: 'test' as const, environment: 'staging' });

    it('builds the input with a scope, the target and the timing', () => {
        const built = buildScheduleInput(filled());
        expect(built).toEqual({ input: { name: 'Nightly', scope: 'github:acme/app', cron: '0 9 * * 1', timezone: 'Europe/Paris', mode: 'test', target: { type: 'task' }, instruction: 'Smoke test it', environment: 'staging', variables: {}, enabled: true, overlap: 'skip' } });
    });

    it('uses a typed repository when no project is picked', () => {
        const built = buildScheduleInput({ ...filled(), place: undefined, repository: 'acme/app' });
        expect('input' in built && built.input.repository).toBe('acme/app');
        expect('input' in built && built.input.scope).toBeUndefined();
    });

    it('reports a missing name, project or task', () => {
        expect(buildScheduleInput({ ...filled(), name: ' ' })).toEqual({ error: 'Give the schedule a name.' });
        expect(buildScheduleInput({ ...filled(), place: undefined })).toMatchObject({ error: expect.stringContaining('project') });
        expect(buildScheduleInput({ ...filled(), instruction: '' })).toMatchObject({ error: expect.stringContaining('own words') });
    });

    it('carries playbook variables only with a playbook', () => {
        const form = { ...filled(), variables: 'env = staging\nteam=core' };
        expect('input' in buildScheduleInput(form) && (buildScheduleInput(form) as { input: { variables: object } }).input.variables).toEqual({});
        const withPlaybook = buildScheduleInput({ ...form, playbookId: 'abc' });
        expect(withPlaybook).toMatchObject({ input: { playbookId: 'abc', variables: { env: 'staging', team: 'core' } } });
        expect(parseVariables('oops')).toEqual({ error: '“oops” is not name=value.' });
    });

    it('round-trips a stored schedule through the form', () => {
        const schedule: ScheduleLike = { name: 'Rel', scope: 'jira:PROJ', repository: null, cron: '0 8 * * 1-5', timezone: 'UTC', mode: 'review', target: { type: 'release', tag: 'v1', previousTag: 'v0' }, instruction: 'x', environment: null, playbookId: null, variables: {}, overlap: 'allow', enabled: false };
        const form = scheduleToForm(schedule);
        expect(form.place).toEqual({ platform: 'jira', id: 'PROJ' });
        const built = buildScheduleInput(form);
        expect(built).toMatchObject({ input: { scope: 'jira:PROJ', target: schedule.target, overlap: 'allow', enabled: false, cron: '0 8 * * 1-5' } });
    });

    it('splits scopes', () => {
        expect(splitScope('github:acme/app')).toEqual({ platform: 'github', id: 'acme/app' });
        expect(splitScope(null)).toBeUndefined();
    });

    it('examples fill the form with a valid cron preset', () => {
        expect(EXAMPLES).toHaveLength(3);
        for (const example of EXAMPLES) {
            const form = exampleForm(example, 'UTC');
            expect(form.name).toBe(example.title === 'Monday digest of stale pull requests' ? 'Stale pull requests digest' : form.name);
            expect(cronToPreset(form.cron)).not.toBeNull();
        }
    });
});
