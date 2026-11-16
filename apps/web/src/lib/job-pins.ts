/**
 * Pinned jobs and their private note, kept per signed-in person in this browser. A pin is a shortcut to a job and a
 * place for the note that is not worth putting on the job itself; nothing is stored on the server.
 */

export type PinnedJob = {
    id: string;
    title: string | null;
    sourceRef: string;
    repositoryFullName: string;
    state: string;
    note: string;
    pinnedAt: string;
};

export type PinStorage = Pick<Storage, 'getItem' | 'setItem'>;

const MAX_PINS = 50;
const MAX_NOTE = 2000;

const defaultStorage = (): PinStorage | null => {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
};

/** Namespaced by person: two accounts in one browser never see each other's pins. */
export const pinsKey = (user: string | null | undefined): string => `ap-job-pins:${(user ?? '').trim().toLowerCase() || 'anonymous'}`;

const clean = (value: unknown): string => (typeof value === 'string' ? value : '');

function normalize(value: unknown): PinnedJob | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const id = clean(entry.id).slice(0, 100);
    const sourceRef = clean(entry.sourceRef).slice(0, 300);
    const repositoryFullName = clean(entry.repositoryFullName).slice(0, 300);
    if (!id || !sourceRef || !repositoryFullName) return null;
    return {
        id,
        title: clean(entry.title).slice(0, 500) || null,
        sourceRef,
        repositoryFullName,
        state: clean(entry.state).slice(0, 40) || 'QUEUED',
        note: clean(entry.note).trim().slice(0, MAX_NOTE),
        pinnedAt: Number.isFinite(Date.parse(clean(entry.pinnedAt))) ? clean(entry.pinnedAt) : new Date(0).toISOString(),
    };
}

export function readPins(user: string | null | undefined, storage: PinStorage | null = defaultStorage()): PinnedJob[] {
    if (!storage) return [];
    try {
        const parsed: unknown = JSON.parse(storage.getItem(pinsKey(user)) ?? '[]');
        if (!Array.isArray(parsed)) return [];
        return parsed.map(normalize).filter((entry): entry is PinnedJob => entry !== null).slice(0, MAX_PINS);
    } catch {
        return [];
    }
}

export function writePins(user: string | null | undefined, pins: readonly PinnedJob[], storage: PinStorage | null = defaultStorage()): PinnedJob[] {
    const list = pins.slice(0, MAX_PINS);
    try {
        storage?.setItem(pinsKey(user), JSON.stringify(list));
    } catch {
        // The pin still works for this visit; only remembering it failed.
    }
    return list;
}

export const isPinned = (pins: readonly PinnedJob[], id: string): boolean => pins.some((pin) => pin.id === id);

/** Adds a job to the top, or removes it when it is already pinned. The note survives a re-pin when the caller passes it. */
export function togglePin(
    pins: readonly PinnedJob[],
    job: Pick<PinnedJob, 'id' | 'sourceRef' | 'repositoryFullName'> & Partial<Pick<PinnedJob, 'title' | 'state' | 'note'>>,
    options: { now?: string } = {},
): PinnedJob[] {
    if (isPinned(pins, job.id)) return pins.filter((pin) => pin.id !== job.id);
    const entry: PinnedJob = {
        id: job.id,
        title: job.title ?? null,
        sourceRef: job.sourceRef,
        repositoryFullName: job.repositoryFullName,
        state: job.state ?? 'QUEUED',
        note: (job.note ?? '').trim().slice(0, MAX_NOTE),
        pinnedAt: options.now ?? new Date().toISOString(),
    };
    return [entry, ...pins].slice(0, MAX_PINS);
}

/** Replaces one note; a blank note clears it. The list is unchanged when the job is not pinned. */
export function setPinNote(pins: readonly PinnedJob[], id: string, note: string): PinnedJob[] {
    return pins.map((pin) => (pin.id === id ? { ...pin, note: note.trim().slice(0, MAX_NOTE) } : pin));
}

/** Filters the loaded rows to the pinned ids; the rows keep the list's own order. */
export function pinnedOnly<T extends { id: string }>(rows: readonly T[], pins: readonly PinnedJob[]): T[] {
    const ids = new Set(pins.map((pin) => pin.id));
    return rows.filter((row) => ids.has(row.id));
}
