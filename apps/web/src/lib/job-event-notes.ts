/**
 * Pinned job events and the notes attached to them, kept in this browser per job. Pinning a raw event is how a person
 * marks "this is the one that matters" in a long timeline; the note explains why.
 */

export type EventPinSource = {
    id: string;
    seq: number;
    type: string;
    level?: string;
    message: string | null;
    createdAt: string;
};

export type EventPin = {
    eventId: string;
    seq: number;
    type: string;
    level: string;
    message: string;
    at: string;
    note: string;
    pinnedAt: string;
};

export type EventPinStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const eventPinKey = (jobId: string) => `job-event-pins:${jobId}`;
const MAX_PINS = 300;
const MAX_NOTE = 2000;

const defaultStorage = (): EventPinStorage | null => {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
};

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

function normalize(value: unknown): EventPin | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const eventId = clip(entry.eventId, 100);
    if (!eventId) return null;
    const at = typeof entry.at === 'string' && Number.isFinite(Date.parse(entry.at)) ? entry.at : new Date(0).toISOString();
    return {
        eventId,
        seq: typeof entry.seq === 'number' && Number.isFinite(entry.seq) ? entry.seq : 0,
        type: clip(entry.type, 200),
        level: clip(entry.level, 20) || 'info',
        message: clip(entry.message, 4000),
        at,
        note: clip(entry.note, MAX_NOTE),
        pinnedAt: typeof entry.pinnedAt === 'string' && Number.isFinite(Date.parse(entry.pinnedAt)) ? entry.pinnedAt : at,
    };
}

export function readEventPins(jobId: string, storage: EventPinStorage | null = defaultStorage()): EventPin[] {
    if (!storage) return [];
    try {
        const parsed: unknown = JSON.parse(storage.getItem(eventPinKey(jobId)) ?? '[]');
        if (!Array.isArray(parsed)) return [];
        return parsed.map(normalize).filter((entry): entry is EventPin => entry !== null).slice(0, MAX_PINS);
    } catch {
        return [];
    }
}

export function writeEventPins(jobId: string, pins: readonly EventPin[], storage: EventPinStorage | null = defaultStorage()): EventPin[] {
    const list = pins.slice(0, MAX_PINS);
    try {
        storage?.setItem(eventPinKey(jobId), JSON.stringify(list));
    } catch {
        // The pin stays on screen for this visit; only remembering it failed.
    }
    return list;
}

/** Pinning is idempotent: pinning an already-pinned event keeps its note. */
export function pinEvent(jobId: string, event: EventPinSource, options: { storage?: EventPinStorage | null; pinnedAt?: string } = {}): EventPin[] {
    const storage = options.storage === undefined ? defaultStorage() : options.storage;
    const pins = readEventPins(jobId, storage);
    if (pins.some((pin) => pin.eventId === event.id)) return pins;
    const pin: EventPin = {
        eventId: event.id,
        seq: event.seq,
        type: event.type,
        level: event.level ?? 'info',
        message: clip(event.message, 4000),
        at: event.createdAt,
        note: '',
        pinnedAt: options.pinnedAt ?? new Date().toISOString(),
    };
    return writeEventPins(jobId, [pin, ...pins], storage);
}

export const unpinEvent = (jobId: string, eventId: string, storage: EventPinStorage | null = defaultStorage()): EventPin[] =>
    writeEventPins(jobId, readEventPins(jobId, storage).filter((pin) => pin.eventId !== eventId), storage);

export const setEventPinNote = (jobId: string, eventId: string, note: string, storage: EventPinStorage | null = defaultStorage()): EventPin[] =>
    writeEventPins(jobId, readEventPins(jobId, storage).map((pin) => (pin.eventId === eventId ? { ...pin, note: clip(note.trim(), MAX_NOTE) } : pin)), storage);

export const pinnedIds = (pins: readonly EventPin[]): Set<string> => new Set(pins.map((pin) => pin.eventId));

/** The timeline's "pinned only" filter; with the toggle off every event is shown. */
export function filterPinned<T extends { id: string }>(events: readonly T[], pins: readonly EventPin[], onlyPinned = false): T[] {
    if (!onlyPinned) return [...events];
    const ids = pinnedIds(pins);
    return events.filter((event) => ids.has(event.id));
}
