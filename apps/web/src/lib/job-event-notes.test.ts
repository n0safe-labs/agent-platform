import { describe, expect, it } from 'vitest';
import { filterPinned, pinEvent, pinnedIds, readEventPins, setEventPinNote, unpinEvent, type EventPinStorage } from './job-event-notes';

const store = (): EventPinStorage & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

const event = (id: string, seq = 1) => ({ id, seq, type: 'agent.tool.started', level: 'info', message: `message ${id}`, createdAt: '2026-01-01T10:00:00.000Z' });

describe('event pins', () => {
    it('pins an event once, per job, keeping its note on a repeated pin', () => {
        const storage = store();
        const first = pinEvent('job-1', event('e1'), { storage, pinnedAt: '2026-01-01T11:00:00.000Z' });
        expect(first).toMatchObject([{ eventId: 'e1', seq: 1, note: '' }]);
        setEventPinNote('job-1', 'e1', '  the turn that broke  ', storage);
        const again = pinEvent('job-1', event('e1', 2), { storage });
        expect(again).toHaveLength(1);
        expect(again[0]?.note).toBe('the turn that broke');
        expect(again[0]?.seq).toBe(1);
        expect(readEventPins('job-2', storage)).toEqual([]);
    });

    it('unpins and keeps pins newest first', () => {
        const storage = store();
        pinEvent('job', event('e1'), { storage });
        pinEvent('job', event('e2'), { storage });
        expect(readEventPins('job', storage).map((pin) => pin.eventId)).toEqual(['e2', 'e1']);
        expect(unpinEvent('job', 'e2', storage).map((pin) => pin.eventId)).toEqual(['e1']);
        expect(pinnedIds(readEventPins('job', storage))).toEqual(new Set(['e1']));
    });

    it('filters events down to the pinned ids only when asked', () => {
        const storage = store();
        pinEvent('job', event('e2'), { storage });
        const events = [event('e1'), event('e2'), event('e3')];
        expect(filterPinned(events, readEventPins('job', storage)).map((entry) => entry.id)).toEqual(['e1', 'e2', 'e3']);
        expect(filterPinned(events, readEventPins('job', storage), true).map((entry) => entry.id)).toEqual(['e2']);
    });

    it('drops corrupt rows instead of failing the panel', () => {
        const storage = store();
        storage.setItem('job-event-pins:job', JSON.stringify([{ eventId: '', type: 'x' }, null, { eventId: 'ok', type: 't', at: '2026-01-01T00:00:00.000Z' }]));
        expect(readEventPins('job', storage).map((pin) => pin.eventId)).toEqual(['ok']);
    });
});
