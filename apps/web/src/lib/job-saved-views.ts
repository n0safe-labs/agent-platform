/**
 * Team saved job views: the shape the API returns, how server and browser views are merged, and who may change one.
 * Pure; the jobs page owns the queries and the dialogs.
 */
import type { SavedView } from './job-list';

export interface ServerJobView {
    id: string;
    name: string;
    owner: string;
    shared: boolean;
    state: string;
    repository: string;
    query: string;
    role: string;
    sort: 'createdAt' | 'updatedAt';
    createdAt: string;
    updatedAt: string;
}

const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** A stored view is untrusted: keep what has an id and a name, drop the rest. */
export function normalizeServerView(value: unknown): ServerJobView | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = clean(entry.id, 80);
    const name = clean(entry.name, 60);
    const owner = clean(entry.owner, 120);
    if (!id || !name || !owner) return null;
    return {
        id,
        name,
        owner,
        shared: entry.shared === true,
        state: clean(entry.state, 40),
        repository: clean(entry.repository, 200),
        query: clean(entry.query, 120),
        role: clean(entry.role, 40),
        sort: entry.sort === 'updatedAt' ? 'updatedAt' : 'createdAt',
        createdAt: clean(entry.createdAt, 40),
        updatedAt: clean(entry.updatedAt, 40),
    };
}

const toSaved = (view: ServerJobView): SavedView => ({
    id: view.id,
    name: view.name,
    state: view.state,
    repository: view.repository,
    query: view.query,
    role: view.role,
    sort: view.sort,
});

/**
 * Server views first, then the browser-only views whose names the server does not already have. A shared view and a
 * local view with the same name are the same view: server wins, so a teammate's copy is what everyone applies.
 */
export function mergeSavedViews(server: readonly ServerJobView[], local: readonly SavedView[]): SavedView[] {
    const names = new Set(server.map((view) => view.name));
    return [...server.map(toSaved), ...local.filter((view) => !names.has(view.name))];
}

/** The owner edits theirs; an administrator edits any. A shared view is still only its owner's to change. */
export function canManageView(view: Pick<ServerJobView, 'owner'>, actor: string | null | undefined, isAdmin: boolean): boolean {
    return Boolean(actor) && (isAdmin || view.owner === actor);
}
