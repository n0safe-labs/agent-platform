import { describe, expect, it } from 'vitest';
import { markSeen, sortConversations, unreadIds } from './assistant-conversations';

const at = (day: number) => new Date(2026, 0, day, 12).toISOString();
const conversation = (id: string, pinned: boolean, day: number, title = id) => ({ id, title, pinned, updatedAt: at(day) });

describe('sortConversations', () => {
    it('puts pinned conversations first, then the most recent', () => {
        const sorted = sortConversations([conversation('old', false, 1), conversation('pinned-old', true, 2), conversation('new', false, 9), conversation('pinned-new', true, 5)]);
        expect(sorted.map((entry) => entry.id)).toEqual(['pinned-new', 'pinned-old', 'new', 'old']);
    });

    it('breaks ties by title and does not change the input', () => {
        const input = [conversation('b', false, 3, 'Beta'), conversation('a', false, 3, 'Alpha')];
        expect(sortConversations(input).map((entry) => entry.id)).toEqual(['a', 'b']);
        expect(input.map((entry) => entry.id)).toEqual(['b', 'a']);
    });

    it('treats a missing or invalid date as oldest', () => {
        const sorted = sortConversations([{ id: 'bad', title: 'bad', pinned: false, updatedAt: 'nope' }, { id: 'ok', title: 'ok', pinned: false, updatedAt: at(2) }]);
        expect(sorted.map((entry) => entry.id)).toEqual(['ok', 'bad']);
    });
});

describe('unread', () => {
    const list = [conversation('a', false, 3), conversation('b', false, 5), conversation('pinned', true, 9)];

    it('marks conversations touched after they were read', () => {
        expect([...unreadIds(list, { a: at(3), b: at(1) })].sort()).toEqual(['b', 'pinned']);
        expect([...unreadIds(list, { a: at(3), b: at(5), pinned: at(9) })]).toEqual([]);
    });

    it('can mark one as seen without touching the others', () => {
        const before = { a: at(1) };
        const after = markSeen(before, 'a', at(3));
        expect(after).toEqual({ a: at(3) });
        expect(markSeen(after, 'a', at(2))).toBe(after);
        expect(before).toEqual({ a: at(1) });
    });
});
