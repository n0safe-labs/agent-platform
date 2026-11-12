import { describe, expect, it } from 'vitest';
import { plan, type ActiveJob } from './orchestration';

const NOW = Date.parse('2026-11-12T10:00:00Z');
const job = (id: string, over: Partial<ActiveJob> = {}): ActiveJob => ({
    id,
    state: 'RUNNING',
    codePlugin: 'github',
    repository: 'acme/portal',
    project: 'jira:PORTAL',
    ref: `PORTAL-${id.length}`,
    title: `Task ${id}`,
    text: `unrelated ${id}`,
    parentJobId: null,
    createdAt: NOW - 60_000,
    startedAt: NOW - 50_000,
    touched: [],
    claimed: [],
    interventions: 0,
    ...over,
});

describe('orchestrator plan', () => {
    it('does nothing when it is off or when nothing collides', () => {
        const a = job('a', { touched: ['src/a.ts'] });
        const b = job('b', { touched: ['src/b.ts'] });
        expect(plan([a, b], 'advise')).toEqual([]);
        expect(plan([a, job('c', { touched: ['src/a.ts'] })], 'off')).toEqual([]);
    });

    it('tells both agents when they are changing the same files, and only the later one is asked to give way', () => {
        const first = job('first', { ref: 'PORTAL-1', startedAt: NOW - 90_000, touched: ['src/payments/charge.ts'] });
        const second = job('second', { ref: 'PORTAL-2', startedAt: NOW - 10_000, claimed: ['src/payments/'] });
        const actions = plan([second, first], 'advise');
        expect(actions.map((action) => [action.kind, action.jobId])).toEqual([['note', 'second'], ['note', 'first']]);
        expect(actions[0].message).toContain('PORTAL-1');
        expect(actions[0].paths).toEqual(['src/payments/charge.ts']);
    });

    it('never flags jobs in different repositories or sub-agents of the same parent', () => {
        const a = job('a', { touched: ['src/a.ts'] });
        expect(plan([a, job('b', { repository: 'acme/other', touched: ['src/a.ts'] })], 'act')).toEqual([]);
        expect(plan([job('p1', { parentJobId: 'root', touched: ['x.ts'] }), job('p2', { parentJobId: 'root', touched: ['x.ts'] })], 'act')).toEqual([]);
        expect(plan([job('parent', { touched: ['x.ts'] }), job('kid', { parentJobId: 'parent', touched: ['x.ts'] })], 'act')).toEqual([]);
    });

    it('two queued jobs have not started colliding yet', () => {
        const a = job('a', { state: 'QUEUED', startedAt: null, claimed: ['src/a.ts'] });
        const b = job('b', { state: 'QUEUED', startedAt: null, claimed: ['src/a.ts'] });
        expect(plan([a, b], 'act')).toEqual([]);
    });

    it('in act mode a queued job that would collide is held, and a running one that already edited the same files is stopped once', () => {
        const first = job('first', { startedAt: NOW - 90_000, touched: ['src/a.ts'] });
        const queued = job('queued', { state: 'QUEUED', startedAt: null, createdAt: NOW - 5_000, claimed: ['src/a.ts'] });
        expect(plan([first, queued], 'act').map((action) => action.kind)).toEqual(['note', 'note', 'hold']);
        expect(plan([first, queued], 'advise').map((action) => action.kind)).toEqual(['note', 'note']);

        const editing = job('editing', { startedAt: NOW - 20_000, touched: ['src/a.ts'] });
        expect(plan([first, editing], 'act').map((action) => action.kind)).toEqual(['note', 'note', 'interrupt']);
        // Already stopped once: it is told, never stopped again.
        expect(plan([first, { ...editing, interventions: 1 }], 'act').map((action) => action.kind)).toEqual(['note', 'note']);
        // Only a claim, no edit yet: a note is enough.
        const claiming = job('claiming', { startedAt: NOW - 20_000, claimed: ['src/a.ts'] });
        expect(plan([first, claiming], 'act').map((action) => action.kind)).toEqual(['note', 'note']);
    });

    it('recognises the same problem written as two tickets', () => {
        const text = 'Login page throws a 500 error when the password contains a percent sign and the user presses enter';
        const a = job('aaaa', { ref: 'PORTAL-10', text, startedAt: NOW - 90_000 });
        const b = job('bbbb', { ref: 'PORTAL-11', text: `${text} on safari`, startedAt: NOW - 10_000 });
        const actions = plan([a, b], 'advise');
        expect(actions.map((action) => [action.reason, action.jobId])).toEqual([['duplicate', 'bbbb'], ['duplicate', 'aaaa']]);
        expect(actions[0].message).toContain('PORTAL-10');
        expect(plan([a, job('cccc', { text: 'Add a dark mode toggle to the settings page of the dashboard' })], 'act')).toEqual([]);
    });

    it('in act mode a queued duplicate is held; the same ticket twice is not a duplicate of itself', () => {
        const text = 'Login page throws a 500 error when the password contains a percent sign and the user presses enter';
        const a = job('a1', { ref: 'PORTAL-10', text, startedAt: NOW - 90_000 });
        const queued = job('b1', { ref: 'PORTAL-11', text, state: 'QUEUED', startedAt: null, createdAt: NOW - 1_000 });
        expect(plan([a, queued], 'act').map((action) => action.kind)).toEqual(['note', 'note', 'hold']);
        expect(plan([a, job('a2', { ref: 'PORTAL-10', text })], 'act')).toEqual([]);
    });
});
