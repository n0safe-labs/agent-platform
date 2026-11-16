import { describe, expect, it } from 'vitest';
import { isPinned, pinsKey, pinnedOnly, readPins, setPinNote, togglePin, writePins, type PinStorage, type PinnedJob } from './job-pins';

const store = (): PinStorage & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

const job = (overrides: Partial<PinnedJob> = {}) => ({
    id: 'job-1',
    sourceRef: 'acme/shop#7',
    repositoryFullName: 'acme/shop',
    title: 'Checkout crashes',
    state: 'FAILED',
    ...overrides,
});

describe('pinned jobs', () => {
    it('is stored per person: two accounts in one browser do not share pins', () => {
        const storage = store();
        writePins('alice', togglePin([], job(), { now: '2026-01-01T00:00:00.000Z' }), storage);
        expect(readPins('alice', storage)).toHaveLength(1);
        expect(readPins('bob', storage)).toEqual([]);
        expect(pinsKey('Alice')).toBe('ap-job-pins:alice');
        expect(pinsKey('')).toBe('ap-job-pins:anonymous');
    });

    it('toggles a job and keeps the newest first', () => {
        const first = togglePin([], job(), { now: '2026-01-01T00:00:00.000Z' });
        const next = togglePin(first, job({ id: 'job-2', sourceRef: 'acme/shop#8' }), { now: '2026-01-02T00:00:00.000Z' });
        expect(next.map((pin) => pin.id)).toEqual(['job-2', 'job-1']);
        expect(isPinned(next, 'job-1')).toBe(true);
        expect(togglePin(next, job()).map((pin) => pin.id)).toEqual(['job-2']);
    });

    it('persists a private note and clears it when blank', () => {
        const storage = store();
        writePins('alice', togglePin([], job()), storage);
        writePins('alice', setPinNote(readPins('alice', storage), 'job-1', '  ask about the retry  '), storage);
        expect(readPins('alice', storage)[0]?.note).toBe('ask about the retry');
        writePins('alice', setPinNote(readPins('alice', storage), 'job-1', '   '), storage);
        expect(readPins('alice', storage)[0]?.note).toBe('');
    });

    it('filters a live list without reordering it', () => {
        const pins = togglePin(togglePin([], job({ id: 'job-2' })), job({ id: 'job-3' }));
        expect(pinnedOnly([{ id: 'job-1' }, { id: 'job-2' }, { id: 'job-3' }], pins).map((row) => row.id)).toEqual(['job-2', 'job-3']);
    });

    it('reads a corrupt store as empty and ignores invalid entries', () => {
        const storage = store();
        storage.setItem(pinsKey('alice'), '{not json');
        expect(readPins('alice', storage)).toEqual([]);
        storage.setItem(pinsKey('alice'), JSON.stringify([{ id: 'x' }]));
        expect(readPins('alice', storage)).toEqual([]);
    });
});
