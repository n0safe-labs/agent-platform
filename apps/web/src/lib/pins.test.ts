import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPinned, MAX_PINNED, pinMessage, pinPreview, readPins, unpinMessage, writePins, type PinnedMessage } from './pins';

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

const pin = (id: string, content = id): PinnedMessage => ({ id, role: 'user', preview: content, createdAt: '2026-01-01T00:00:00Z' });

describe('pinPreview', () => {
    it('drops the hidden page context, folds whitespace and shortens long text', () => {
        expect(pinPreview('[Context: I am looking at job 1.]\n\nwhy?\n  because')).toBe('why? because');
        expect(pinPreview('x'.repeat(200), 20)).toHaveLength(20);
        expect(pinPreview('x'.repeat(200), 20).endsWith('…')).toBe(true);
    });
});

describe('pinMessage and unpinMessage', () => {
    it('puts the newest pin first and keeps one entry per message', () => {
        const pins = pinMessage(pinMessage([], { id: 'a', role: 'user', content: 'one' }), { id: 'b', role: 'assistant', content: 'two' });
        expect(pins.map((entry) => entry.id)).toEqual(['b', 'a']);
        expect(pinMessage(pins, { id: 'a', role: 'user', content: 'again' }).map((entry) => entry.id)).toEqual(['a', 'b']);
    });
    it('caps the list and removes one pin', () => {
        let pins: PinnedMessage[] = [];
        for (let index = 0; index < MAX_PINNED + 3; index++) pins = pinMessage(pins, { id: `p${index}`, role: 'user', content: `m${index}` });
        expect(pins).toHaveLength(MAX_PINNED);
        expect(pins[0]?.id).toBe(`p${MAX_PINNED + 2}`);
        expect(unpinMessage(pins, `p${MAX_PINNED + 2}`).some((entry) => entry.id === `p${MAX_PINNED + 2}`)).toBe(false);
        expect(isPinned(pins, `p${MAX_PINNED + 2}`)).toBe(true);
    });
});

describe('readPins and writePins', () => {
    it('round-trips per conversation and clears when empty', () => {
        writePins('conv-1', [pin('m1')]);
        expect(readPins('conv-1')).toEqual([pin('m1')]);
        expect(readPins('conv-2')).toEqual([]);
        writePins('conv-1', []);
        expect(readPins('conv-1')).toEqual([]);
    });
    it('ignores junk and blocked reads', () => {
        stored.set('ap-assistant-pins:bad', '{not json');
        expect(readPins('bad')).toEqual([]);
        stored.set('ap-assistant-pins:mixed', JSON.stringify([pin('ok'), { id: 1 }, null, 'nope']));
        expect(readPins('mixed')).toEqual([pin('ok')]);
        expect(readPins(null)).toEqual([]);
    });
});
