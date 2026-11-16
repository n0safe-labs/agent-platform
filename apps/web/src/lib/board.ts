/**
 * Jobs Kanban board: lifecycle columns, project swimlanes, queue priority lanes and the
 * choices kept in this browser. Pure so the board stays testable without a browser.
 */

import { projectOf } from './capacity';
import { ROLE_LABEL, STATE_META } from './format';
import type { Tone } from './format';

export type BoardColumnId = 'backlog' | 'running' | 'waiting' | 'review' | 'done' | 'failed';

export interface BoardColumn {
    id: BoardColumnId;
    label: string;
    /** The lifecycle states that land in this column. */
    states: readonly string[];
    tone: Tone;
}

/** One column per step of a job's life; `CLEANING_UP` still belongs to the run. */
export const BOARD_COLUMNS: readonly BoardColumn[] = [
    { id: 'backlog', label: 'Backlog', states: ['QUEUED'], tone: 'plain' },
    { id: 'running', label: 'Running', states: ['SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'CLEANING_UP'], tone: 'info' },
    { id: 'waiting', label: 'Waiting', states: ['WAITING_FOR_INPUT'], tone: 'warn' },
    { id: 'review', label: 'Review', states: ['VALIDATING', 'PUBLISHING'], tone: 'accent' },
    { id: 'done', label: 'Done', states: ['SUCCEEDED'], tone: 'ok' },
    { id: 'failed', label: 'Failed', states: ['FAILED', 'CANCELLED', 'TIMED_OUT'], tone: 'err' },
];

const COLUMN_OF = new Map<string, BoardColumnId>(BOARD_COLUMNS.flatMap((column) => column.states.map((state) => [state, column.id] as const)));

/** A state the board has never heard of stays visible with the work in flight instead of disappearing. */
export const columnOf = (state: string): BoardColumnId => COLUMN_OF.get(state) ?? 'running';

export const groupByColumn = <T extends { state: string }>(rows: T[]): Record<BoardColumnId, T[]> => {
    const grouped = { backlog: [], running: [], waiting: [], review: [], done: [], failed: [] } as Record<BoardColumnId, T[]>;
    for (const row of rows) grouped[columnOf(row.state)].push(row);
    return grouped;
};

export const columnCounts = <T extends { state: string }>(rows: T[]): Record<BoardColumnId, number> => {
    const grouped = groupByColumn(rows);
    return Object.fromEntries(BOARD_COLUMNS.map((column) => [column.id, grouped[column.id].length])) as Record<BoardColumnId, number>;
};

export interface BoardJob {
    id: string;
    state: string;
    priority?: number | null;
    role: string;
    repositoryFullName: string;
    sourceScope?: string | null;
    issueTitle: string | null;
    sourceRef: string;
}

export interface Swimlane<T> {
    /** The project/repository the jobs came from. */
    id: string;
    label: string;
    jobs: T[];
}

/** One lane per project, alphabetical; the same project resolver the capacity page uses. */
export function swimlanes<T extends Pick<BoardJob, 'sourceScope' | 'repositoryFullName'>>(rows: T[]): Swimlane<T>[] {
    const lanes = new Map<string, T[]>();
    for (const row of rows) {
        const id = projectOf(row);
        const lane = lanes.get(id);
        if (lane) lane.push(row);
        else lanes.set(id, [row]);
    }
    return [...lanes.entries()]
        .map(([id, jobs]) => ({ id, label: id, jobs }))
        .sort((left, right) => left.label.localeCompare(right.label));
}

export type PriorityLaneId = 'high' | 'normal' | 'low';

/** The three schedulable bands; anything between them counts as normal. */
export const PRIORITY_LANES: ReadonlyArray<{ id: PriorityLaneId; label: string; priority: number }> = [
    { id: 'high', label: 'High', priority: 10 },
    { id: 'normal', label: 'Normal', priority: 0 },
    { id: 'low', label: 'Low', priority: -10 },
];

export function priorityLane(priority: number | null | undefined): PriorityLaneId {
    const value = priority ?? 0;
    if (value >= 10) return 'high';
    if (value <= -10) return 'low';
    return 'normal';
}

export function priorityForLane(lane: PriorityLaneId): number {
    return PRIORITY_LANES.find((entry) => entry.id === lane)?.priority ?? 0;
}

/**
 * Only a queued job can be rescheduled, and dropping it where it already is changes nothing.
 * Everything else returns null: the board never invents a state transition.
 */
export function priorityChange(job: Pick<BoardJob, 'state' | 'priority'>, lane: PriorityLaneId): number | null {
    if (job.state !== 'QUEUED') return null;
    const next = priorityForLane(lane);
    return (job.priority ?? 0) === next ? null : next;
}

export function groupByPriority<T extends Pick<BoardJob, 'state' | 'priority'>>(rows: T[]): Record<PriorityLaneId, T[]> {
    const grouped: Record<PriorityLaneId, T[]> = { high: [], normal: [], low: [] };
    for (const row of rows) if (row.state === 'QUEUED') grouped[priorityLane(row.priority)].push(row);
    return grouped;
}

/** Work-in-progress ceilings for the columns where work can pile up; terminal columns have no ceiling. */
export const DEFAULT_WIP_LIMITS: Record<BoardColumnId, number | null> = {
    backlog: null,
    running: 6,
    waiting: 4,
    review: 4,
    done: null,
    failed: null,
};

export type WipLevel = 'ok' | 'near' | 'over';

/** `near` starts at 80% of the limit so a full column warns before it overflows. */
export function wipLevel(count: number, limit: number | null): WipLevel {
    if (limit === null || limit <= 0) return 'ok';
    if (count > limit) return 'over';
    return count >= Math.ceil(limit * 0.8) ? 'near' : 'ok';
}

/** `3 / 4` while a ceiling exists, nothing for the terminal columns. */
export function wipLabel(count: number, limit: number | null): string | null {
    return limit === null || limit <= 0 ? null : `${count} / ${limit}`;
}

export type BoardDensity = 'compact' | 'comfortable';

export interface BoardPrefs {
    /** '' means every project. */
    project: string;
    query: string;
    role: string;
    state: string;
    density: BoardDensity;
}

export const DEFAULT_BOARD_PREFS: BoardPrefs = { project: '', query: '', role: '', state: '', density: 'comfortable' };

const KEY = 'ap-job-board';
const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

/** Stored choices are retyped field by field: a stale or hand-edited value must not break the board. */
export function normalizeBoardPrefs(value: unknown): BoardPrefs {
    if (!value || typeof value !== 'object') return DEFAULT_BOARD_PREFS;
    const entry = value as Record<string, unknown>;
    return {
        project: clean(entry.project, 200),
        query: clean(entry.query, 120),
        role: clean(entry.role, 40),
        state: clean(entry.state, 40),
        density: entry.density === 'compact' ? 'compact' : 'comfortable',
    };
}

export function readBoardPrefs(): BoardPrefs {
    if (typeof window === 'undefined') return DEFAULT_BOARD_PREFS;
    try {
        const raw = window.localStorage.getItem(KEY);
        return raw ? normalizeBoardPrefs(JSON.parse(raw)) : DEFAULT_BOARD_PREFS;
    } catch {
        return DEFAULT_BOARD_PREFS;
    }
}

export function writeBoardPrefs(prefs: BoardPrefs): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(KEY, JSON.stringify(normalizeBoardPrefs(prefs)));
    } catch {
        /* storage blocked */
    }
}

/** The board only narrows what the API already returned: project, role and state exactly, text loosely. */
export function filterJobs<T extends BoardJob>(rows: T[], prefs: Pick<BoardPrefs, 'project' | 'query' | 'role' | 'state'>): T[] {
    const query = prefs.query.trim().toLowerCase();
    return rows.filter((row) => {
        if (prefs.project && projectOf(row) !== prefs.project) return false;
        if (prefs.role && row.role !== prefs.role) return false;
        if (prefs.state && row.state !== prefs.state) return false;
        if (!query) return true;
        return (row.issueTitle ?? '').toLowerCase().includes(query) || row.sourceRef.toLowerCase().includes(query) || row.repositoryFullName.toLowerCase().includes(query);
    });
}

export interface BoardView {
    id: string;
    name: string;
    prefs: BoardPrefs;
}

const VIEWS_KEY = 'ap-job-board-views';
const MAX_VIEWS = 12;

function normalizeBoardView(value: unknown): BoardView | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = clean(entry.id, 40);
    const name = clean(entry.name, 60).trim();
    if (!id || !name) return null;
    return { id, name, prefs: normalizeBoardPrefs(entry.prefs) };
}

export function readBoardViews(): BoardView[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(VIEWS_KEY);
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(normalizeBoardView).filter((view): view is BoardView => Boolean(view)).slice(0, MAX_VIEWS) : [];
    } catch {
        return [];
    }
}

export function writeBoardViews(list: BoardView[]): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(VIEWS_KEY, JSON.stringify(list.slice(0, MAX_VIEWS)));
    } catch {
        /* storage blocked */
    }
}

/** Adds a view, replacing one with the same name; the newest is first. */
export function addBoardView(list: BoardView[], name: string, prefs: BoardPrefs, id = String(Date.now())): BoardView[] {
    const label = name.trim().slice(0, 60);
    if (!label) return list;
    return [{ id, name: label, prefs: normalizeBoardPrefs(prefs) }, ...list.filter((view) => view.name !== label)].slice(0, MAX_VIEWS);
}

export function removeBoardView(list: BoardView[], id: string): BoardView[] {
    return list.filter((view) => view.id !== id);
}

/** The line under a saved view's name: the project and the filters that shaped it. */
export function describeBoardView(view: BoardView): string {
    const { project, query, role, state } = view.prefs;
    return [project || 'All projects', query && `“${query}”`, role && (ROLE_LABEL[role] ?? role), state && (STATE_META[state]?.label ?? state)]
        .filter(Boolean)
        .join(' · ');
}
