import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTab, MAX_CHAT_TABS, normalizeTabs, openTab, readTabs, writeTabs } from './chat-tabs';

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

describe('normalizeTabs', () => {
    it('keeps non-empty unique ids, in order, at most the cap', () => {
        expect(normalizeTabs(['a', '', ' a ', 'b', 3, null, 'a'])).toEqual(['a', 'b']);
        expect(normalizeTabs(Array.from({ length: 12 }, (_, index) => `t${index}`))).toHaveLength(MAX_CHAT_TABS);
        expect(normalizeTabs('nope' as unknown as string[])).toEqual([]);
    });
});

describe('openTab', () => {
    it('appends a new conversation and keeps an open one in place', () => {
        expect(openTab(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
        expect(openTab(['a', 'b'], 'a')).toEqual(['a', 'b']);
        expect(openTab(['a'], '')).toEqual(['a']);
    });
    it('drops the oldest tabs past the cap, never the one just opened', () => {
        const full = Array.from({ length: MAX_CHAT_TABS }, (_, index) => `t${index}`);
        expect(openTab(full, 'new')).toEqual([...full.slice(1), 'new']);
        expect(openTab(full, 'new')).toHaveLength(MAX_CHAT_TABS);
    });
});

describe('closeTab', () => {
    it('picks the tab after the closed one, else the one before', () => {
        expect(closeTab(['a', 'b', 'c'], 'a')).toEqual({ tabs: ['b', 'c'], next: 'b' });
        expect(closeTab(['a', 'b', 'c'], 'b')).toEqual({ tabs: ['a', 'c'], next: 'c' });
        expect(closeTab(['a', 'b', 'c'], 'c')).toEqual({ tabs: ['a', 'b'], next: 'b' });
        expect(closeTab(['a'], 'a')).toEqual({ tabs: [], next: null });
    });
    it('leaves the list alone when the id is not open', () => {
        expect(closeTab(['a'], 'z')).toEqual({ tabs: ['a'], next: null });
    });
});

describe('readTabs and writeTabs', () => {
    it('round-trips the open tabs, capped', () => {
        writeTabs(['a', 'a', 'b', '']);
        expect(readTabs()).toEqual(['a', 'b']);
        writeTabs(Array.from({ length: MAX_CHAT_TABS + 4 }, (_, index) => `t${index}`));
        expect(readTabs()).toHaveLength(MAX_CHAT_TABS);
    });
    it('reads nothing from junk or an empty store', () => {
        expect(readTabs()).toEqual([]);
        stored.set('ap-assistant-tabs', '{not json');
        expect(readTabs()).toEqual([]);
        stored.set('ap-assistant-tabs', JSON.stringify('nope'));
        expect(readTabs()).toEqual([]);
    });
});
