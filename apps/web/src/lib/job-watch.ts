/** Jobs this browser watches: the dashboard tells the person when one finishes or needs them. */

import { TERMINAL_STATES } from './format';

export interface WatchedJob {
    id: string;
    title: string;
    /** The state when the person started watching, so the first change is the one that matters. */
    state: string;
    at: number;
}

const KEY = 'ap-watched-jobs';
const EVENT = 'ap-job-watch';
const MAX = 20;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

function normalize(value: unknown): WatchedJob | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = text(entry.id, 64);
    if (!id) return null;
    return { id, title: text(entry.title, 160) || 'Agent job', state: text(entry.state, 40), at: typeof entry.at === 'number' ? entry.at : 0 };
}

export function readWatched(): WatchedJob[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.map(normalize).filter((entry): entry is WatchedJob => Boolean(entry)).slice(0, MAX) : [];
    } catch {
        return [];
    }
}

export function writeWatched(list: WatchedJob[]): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
    } catch {
        /* storage blocked */
    }
}

/** Tells the watcher (and every watch button) that the list changed. */
export function announceWatchChange(): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new Event(EVENT));
}

export function onWatchChange(listener: () => void): () => void {
    if (typeof window === 'undefined') return () => undefined;
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
}

export function watchJob(list: WatchedJob[], entry: Omit<WatchedJob, 'at'>, at = Date.now()): WatchedJob[] {
    return [{ ...entry, at }, ...list.filter((saved) => saved.id !== entry.id)].slice(0, MAX);
}

export function unwatchJob(list: WatchedJob[], id: string): WatchedJob[] {
    return list.filter((entry) => entry.id !== id);
}

/** Compare the stored snapshots with the current states: what to tell the person, and the new snapshots. */
export function collectWatchNotifications(list: WatchedJob[], states: ReadonlyMap<string, string>): { notify: WatchedJob[]; next: WatchedJob[] } {
    const notify: WatchedJob[] = [];
    const next = list.map((entry) => {
        const state = states.get(entry.id);
        if (!state) return entry;
        if (state !== entry.state && (TERMINAL_STATES.includes(state) || state === 'WAITING_FOR_INPUT')) notify.push({ ...entry, state });
        return { ...entry, state };
    });
    return { notify, next };
}

/** The sentence a notification shows. */
export function watchMessage(state: string): string {
    if (state === 'WAITING_FOR_INPUT') return 'The agent needs an answer or an approval.';
    if (state === 'SUCCEEDED') return 'The job succeeded.';
    if (state === 'FAILED') return 'The job failed.';
    if (state === 'TIMED_OUT') return 'The job timed out.';
    if (state === 'CANCELLED') return 'The job was cancelled.';
    return 'The job changed state.';
}
