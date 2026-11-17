/**
 * Jobs-page helpers: saved views, the role filter, bulk selection and CSV export.
 * Pure so the page (and these helpers) stay testable without a browser or a server.
 */

import { FAILURE_LABEL, ROLE_LABEL, STATE_META, TERMINAL_STATES } from './format';

export interface JobListRow {
    id: string;
    state: string;
    role: string;
    repositoryFullName: string;
    sourceRef: string;
    issueTitle: string | null;
    agentProvider: string | null;
    agentModel: string | null;
    createdAt: string;
    durationMs: number | null;
    failureKind: string | null;
}

export interface SavedView {
    id: string;
    name: string;
    state: string;
    repository: string;
    query: string;
    role: string;
    sort: 'createdAt' | 'updatedAt';
}

const KEY = 'ap-job-list-views';
const MAX = 12;

/** What people ask for most: what broke, and what is waiting on them. */
export const PRESET_VIEWS: SavedView[] = [
    { id: 'preset-failed', name: 'Failed', state: 'FAILED', repository: '', query: '', role: '', sort: 'createdAt' },
    { id: 'preset-awaiting', name: 'Awaiting me', state: 'WAITING_FOR_INPUT', repository: '', query: '', role: '', sort: 'createdAt' },
];

const clean = (value: unknown): string => (typeof value === 'string' ? value : '');

function normalize(value: unknown): SavedView | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = clean(entry.id).slice(0, 40);
    const name = clean(entry.name).trim().slice(0, 60);
    if (!id || !name) return null;
    return {
        id,
        name,
        state: clean(entry.state).slice(0, 40),
        repository: clean(entry.repository).slice(0, 200),
        query: clean(entry.query).slice(0, 120),
        role: clean(entry.role).slice(0, 40),
        sort: entry.sort === 'updatedAt' ? 'updatedAt' : 'createdAt',
    };
}

/** The presets ship on first visit; once anything is stored, the stored list wins (so deletions stick). */
export function readSavedViews(): SavedView[] {
    if (typeof window === 'undefined') return PRESET_VIEWS;
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw === null) return PRESET_VIEWS;
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(normalize).filter((entry): entry is SavedView => Boolean(entry)).slice(0, MAX) : [];
    } catch {
        return [];
    }
}

export function writeSavedViews(list: SavedView[]): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
    } catch {
        /* storage blocked */
    }
}

/** Adds a view, replacing one with the same name; the newest is first. */
export function addSavedView(list: SavedView[], entry: Omit<SavedView, 'id'>, id = String(Date.now())): SavedView[] {
    const name = entry.name.trim().slice(0, 60);
    if (!name) return list;
    return [{ ...entry, id, name }, ...list.filter((view) => view.name !== name)].slice(0, MAX);
}

export function removeSavedView(list: SavedView[], id: string): SavedView[] {
    return list.filter((view) => view.id !== id);
}

export type JobViewMode = 'tree' | 'flat';

const VIEW_KEY = 'ap-job-list-view-mode';

/** The tree/flat choice follows this browser, like the saved views. */
export function readViewMode(): JobViewMode {
    if (typeof window === 'undefined') return 'tree';
    try {
        return window.localStorage.getItem(VIEW_KEY) === 'flat' ? 'flat' : 'tree';
    } catch {
        return 'tree';
    }
}

export function writeViewMode(mode: JobViewMode): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(VIEW_KEY, mode);
    } catch {
        /* storage blocked */
    }
}

/** One line for the tooltip: only the filters that narrow the table are named. */
export function describeSavedView(view: Omit<SavedView, 'id' | 'name'>): string {
    return [
        view.query && `“${view.query}”`,
        view.state && (STATE_META[view.state]?.label ?? view.state),
        view.repository,
        view.role && (ROLE_LABEL[view.role] ?? view.role),
        view.sort === 'updatedAt' && 'recently updated',
    ]
        .filter(Boolean)
        .join(' · ') || 'everything, newest first';
}

/** The role is not a server filter: it narrows the rows already on the page. */
export function byRole<T extends Pick<JobListRow, 'role'>>(rows: T[], role: string): T[] {
    return role ? rows.filter((row) => row.role === role) : rows;
}

/** Retry makes a fresh run from a finished job; cancel only means something before it finishes. */
export const retryable = (row: Pick<JobListRow, 'state'>): boolean => TERMINAL_STATES.includes(row.state);
export const cancellable = (row: Pick<JobListRow, 'state'>): boolean => !TERMINAL_STATES.includes(row.state);

/** The one thing a person can do next, in the order that unblocks the most work: answer, approve, retry, open, stop. */
export type JobNextActionKind = 'retry' | 'answer' | 'approve' | 'open_pr' | 'stop';

export interface JobNextAction {
    kind: JobNextActionKind;
    label: string;
}

/** The fields an outcome or a next action reads; the summary already carries all of them. */
export interface JobSignal {
    state: string;
    waitingFor?: string | null;
    pullRequestUrl?: string | null;
    failureKind?: string | null;
    failureMessage?: string | null;
}

export function nextAction(job: JobSignal): JobNextAction | null {
    if (job.state === 'WAITING_FOR_INPUT') {
        return job.waitingFor === 'access' ? { kind: 'approve', label: 'Approve' } : { kind: 'answer', label: 'Answer' };
    }
    if (job.state === 'FAILED' || job.state === 'TIMED_OUT' || job.state === 'CANCELLED') return { kind: 'retry', label: 'Retry' };
    if (job.state === 'SUCCEEDED') return job.pullRequestUrl ? { kind: 'open_pr', label: 'Open PR' } : null;
    return TERMINAL_STATES.includes(job.state) ? null : { kind: 'stop', label: 'Stop' };
}

/** The short outcome line under the title: why it stopped, what it waits on, or what it produced. */
export function jobOutcome(job: JobSignal): string | null {
    if (job.state === 'FAILED' || job.state === 'TIMED_OUT') return FAILURE_LABEL[job.failureKind ?? ''] ?? job.failureMessage?.trim() ?? null;
    if (job.state === 'WAITING_FOR_INPUT') return job.waitingFor === 'access' ? 'Needs an approval' : 'Needs an answer';
    if (job.state === 'SUCCEEDED' && job.pullRequestUrl) return 'Pull request ready';
    if (job.state === 'CANCELLED') return 'Stopped';
    return null;
}

/** Measured money, or the honest absence of it: an unpriced or unreported job is never a zero. */
export interface CostView {
    source: 'measured' | 'unreported';
    costUsd: number | null;
}

export function costView(cost: { costUsd: number | null; priced: boolean } | null | undefined): CostView {
    return cost && cost.priced && cost.costUsd !== null ? { source: 'measured', costUsd: cost.costUsd } : { source: 'unreported', costUsd: null };
}

export function toggleId(ids: string[], id: string): string[] {
    return ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
}

/** Ticks every shown row; unticking removes only the shown ones. */
export function toggleAll(ids: string[], shown: string[]): string[] {
    return shown.every((id) => ids.includes(id)) ? ids.filter((id) => !shown.includes(id)) : [...new Set([...ids, ...shown])];
}

type CsvValue = string | number | null | undefined;

/** Quote when needed, and defuse spreadsheet formulas (`=cmd|...`) that a title could smuggle in. */
export function csvCell(value: CsvValue): string {
    if (value === null || value === undefined) return '';
    const text = /^[=+\-@\t\r]/.test(String(value)) ? `'${value}` : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const CSV_COLUMNS: Array<[string, (row: JobListRow) => CsvValue]> = [
    ['id', (row) => row.id],
    ['state', (row) => row.state],
    ['repository', (row) => row.repositoryFullName],
    ['issue', (row) => row.sourceRef],
    ['role', (row) => row.role],
    ['provider', (row) => row.agentProvider],
    ['model', (row) => row.agentModel],
    ['created', (row) => row.createdAt],
    ['duration_ms', (row) => row.durationMs],
    ['failure_kind', (row) => row.failureKind],
];

/** The rows exactly as filtered, with a header row. */
export function jobsToCsv(rows: JobListRow[]): string {
    return [CSV_COLUMNS.map(([header]) => header).join(','), ...rows.map((row) => CSV_COLUMNS.map(([, read]) => csvCell(read(row))).join(','))].join('\n');
}
