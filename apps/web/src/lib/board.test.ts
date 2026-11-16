import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_BOARD_PREFS,
    BOARD_COLUMNS,
    DEFAULT_WIP_LIMITS,
    addBoardView,
    columnCounts,
    columnOf,
    describeBoardView,
    filterJobs,
    groupByColumn,
    groupByPriority,
    normalizeBoardPrefs,
    priorityChange,
    priorityForLane,
    priorityLane,
    readBoardPrefs,
    readBoardViews,
    removeBoardView,
    swimlanes,
    wipLabel,
    wipLevel,
    writeBoardPrefs,
    writeBoardViews,
    type BoardJob,
} from './board';

const stored = new Map<string, string>();

beforeEach(() => {
    stored.clear();
    Object.assign(globalThis, {
        window: {
            localStorage: {
                getItem: (key: string) => stored.get(key) ?? null,
                setItem: (key: string, value: string) => void stored.set(key, value),
                removeItem: (key: string) => void stored.delete(key),
            },
        },
    });
});

afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
});

const job = (overrides: Partial<BoardJob> = {}): BoardJob => ({
    id: 'job-1',
    state: 'QUEUED',
    priority: 0,
    role: 'issue_solver',
    repositoryFullName: 'acme/shop',
    sourceScope: 'acme/shop',
    issueTitle: 'Checkout crashes',
    sourceRef: 'acme/shop#7',
    ...overrides,
});

describe('lifecycle columns', () => {
    it('maps every state to its column', () => {
        expect(columnOf('QUEUED')).toBe('backlog');
        expect(columnOf('RUNNING')).toBe('running');
        expect(columnOf('PROVISIONING')).toBe('running');
        expect(columnOf('WAITING_FOR_INPUT')).toBe('waiting');
        expect(columnOf('VALIDATING')).toBe('review');
        expect(columnOf('PUBLISHING')).toBe('review');
        expect(columnOf('SUCCEEDED')).toBe('done');
        expect(columnOf('FAILED')).toBe('failed');
        expect(columnOf('CANCELLED')).toBe('failed');
        expect(columnOf('TIMED_OUT')).toBe('failed');
        // An unknown state stays visible rather than vanishing.
        expect(columnOf('SOMETHING_NEW')).toBe('running');
    });

    it('covers each state once and counts rows per column', () => {
        const states = BOARD_COLUMNS.flatMap((column) => column.states);
        expect(new Set(states).size).toBe(states.length);
        const rows = [job({ id: 'a', state: 'QUEUED' }), job({ id: 'b', state: 'RUNNING' }), job({ id: 'c', state: 'FAILED' }), job({ id: 'd', state: 'TIMED_OUT' }), job({ id: 'e', state: 'SUCCEEDED' })];
        expect(columnCounts(rows)).toEqual({ backlog: 1, running: 1, waiting: 0, review: 0, done: 1, failed: 2 });
        expect(groupByColumn(rows).failed.map((row) => row.id)).toEqual(['c', 'd']);
    });
});

describe('project swimlanes', () => {
    it('groups by source scope, then by code repository, and sorts lanes', () => {
        const rows = [
            job({ id: 'a', sourceScope: 'acme/shop' }),
            job({ id: 'b', sourceScope: 'acme/billing' }),
            job({ id: 'c', sourceScope: 'acme/shop' }),
            job({ id: 'd', sourceScope: '', repositoryFullName: 'acme/docs' }),
        ];
        expect(swimlanes(rows).map((lane) => [lane.id, lane.jobs.map((entry) => entry.id)])).toEqual([
            ['acme/billing', ['b']],
            ['acme/docs', ['d']],
            ['acme/shop', ['a', 'c']],
        ]);
    });

    it('keeps one lane when a job has no project anywhere', () => {
        expect(swimlanes([job({ sourceScope: '', repositoryFullName: '' })])).toEqual([{ id: 'Unknown project', label: 'Unknown project', jobs: [job({ sourceScope: '', repositoryFullName: '' })] }]);
    });
});

describe('priority lanes', () => {
    it('bands priorities and maps a lane back to its value', () => {
        expect(priorityLane(10)).toBe('high');
        expect(priorityLane(3)).toBe('normal');
        expect(priorityLane(null)).toBe('normal');
        expect(priorityLane(-10)).toBe('low');
        expect(priorityForLane('high')).toBe(10);
        expect(priorityForLane('normal')).toBe(0);
        expect(priorityForLane('low')).toBe(-10);
    });

    it('only reschedules queued jobs, and only when the band changes', () => {
        expect(priorityChange(job({ priority: 0 }), 'high')).toBe(10);
        expect(priorityChange(job({ priority: 10 }), 'high')).toBeNull();
        expect(priorityChange(job({ state: 'RUNNING' }), 'low')).toBeNull();
        expect(priorityChange(job({ state: 'FAILED' }), 'high')).toBeNull();
        expect(groupByPriority([job({ id: 'a', priority: 10 }), job({ id: 'b', priority: -10 }), job({ id: 'c', state: 'RUNNING' })])).toEqual({
            high: [job({ id: 'a', priority: 10 })],
            normal: [],
            low: [job({ id: 'b', priority: -10 })],
        });
    });
});

describe('WIP limits', () => {
    it('warns near the ceiling and marks an overflow', () => {
        expect(wipLevel(2, 6)).toBe('ok');
        expect(wipLevel(5, 6)).toBe('near');
        expect(wipLevel(6, 6)).toBe('near');
        expect(wipLevel(7, 6)).toBe('over');
        expect(wipLevel(40, null)).toBe('ok');
    });

    it('labels only the columns that have a ceiling', () => {
        expect(wipLabel(3, 4)).toBe('3 / 4');
        expect(wipLabel(3, null)).toBeNull();
        expect(DEFAULT_WIP_LIMITS.running).toBe(6);
        expect(DEFAULT_WIP_LIMITS.done).toBeNull();
    });
});

describe('saved board views', () => {
    it('adds, replaces by name and caps the list', () => {
        const prefs = { ...DEFAULT_BOARD_PREFS, project: 'acme/shop' };
        const once = addBoardView([], 'Shop', prefs, 'one');
        expect(once).toEqual([{ id: 'one', name: 'Shop', prefs }]);
        const replaced = addBoardView(once, 'Shop', { ...prefs, state: 'FAILED' }, 'two');
        expect(replaced).toEqual([{ id: 'two', name: 'Shop', prefs: { ...prefs, state: 'FAILED' } }]);
        expect(addBoardView([], '   ', prefs)).toEqual([]);
        let list: ReturnType<typeof addBoardView> = [];
        for (let index = 0; index < 15; index += 1) list = addBoardView(list, `View ${index}`, prefs, String(index));
        expect(list).toHaveLength(12);
        expect(removeBoardView(list, '14').map((view) => view.id)).not.toContain('14');
    });

    it('round-trips through storage and drops junk', () => {
        expect(readBoardViews()).toEqual([]);
        const prefs = { ...DEFAULT_BOARD_PREFS, project: 'acme/shop', query: 'crash' };
        writeBoardViews(addBoardView([], 'Shop crashes', prefs, 'v1'));
        expect(readBoardViews()).toEqual([{ id: 'v1', name: 'Shop crashes', prefs }]);
        stored.set('ap-job-board-views', '{not json');
        expect(readBoardViews()).toEqual([]);
        stored.set('ap-job-board-views', JSON.stringify([{ id: '', name: 'x' }, 42, { id: 'ok', name: 'Kept', prefs: { density: 'huge' } }]));
        expect(readBoardViews()).toEqual([{ id: 'ok', name: 'Kept', prefs: DEFAULT_BOARD_PREFS }]);
    });

    it('describes the filters that shaped a view', () => {
        expect(describeBoardView({ id: 'v', name: 'Failed', prefs: { ...DEFAULT_BOARD_PREFS, state: 'FAILED' } })).toBe('All projects · Failed');
    });
});

describe('persisted board choices', () => {
    it('starts from the defaults and round-trips a choice', () => {
        expect(readBoardPrefs()).toEqual(DEFAULT_BOARD_PREFS);
        const prefs = { project: 'acme/shop', query: 'checkout', role: 'issue_solver', state: 'FAILED', density: 'compact' as const };
        writeBoardPrefs(prefs);
        expect(readBoardPrefs()).toEqual(prefs);
    });

    it('drops junk instead of trusting it', () => {
        expect(normalizeBoardPrefs({ density: 'huge', project: 42 })).toEqual(DEFAULT_BOARD_PREFS);
        expect(normalizeBoardPrefs(null)).toEqual(DEFAULT_BOARD_PREFS);
        stored.set('ap-job-board', '{not json');
        expect(readBoardPrefs()).toEqual(DEFAULT_BOARD_PREFS);
    });

    it('narrows by project, role, state and text', () => {
        const rows = [
            job({ id: 'a', sourceScope: 'acme/shop', issueTitle: 'Checkout crashes' }),
            job({ id: 'b', sourceScope: 'acme/billing', issueTitle: 'Invoice drift', role: 'code_reviewer' }),
            job({ id: 'c', state: 'FAILED', sourceScope: 'acme/shop', sourceRef: 'acme/shop#9', issueTitle: 'Flaky deploy' }),
        ];
        const prefs = { project: '', query: '', role: '', state: '' };
        expect(filterJobs(rows, prefs).map((row) => row.id)).toEqual(['a', 'b', 'c']);
        expect(filterJobs(rows, { ...prefs, project: 'acme/shop' }).map((row) => row.id)).toEqual(['a', 'c']);
        expect(filterJobs(rows, { ...prefs, role: 'code_reviewer' }).map((row) => row.id)).toEqual(['b']);
        expect(filterJobs(rows, { ...prefs, state: 'FAILED' }).map((row) => row.id)).toEqual(['c']);
        expect(filterJobs(rows, { ...prefs, query: 'CHECKOUT' }).map((row) => row.id)).toEqual(['a']);
        expect(filterJobs(rows, { ...prefs, query: '#9' }).map((row) => row.id)).toEqual(['c']);
    });
});
