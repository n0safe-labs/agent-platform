import { describe, expect, it } from 'vitest';
import { collectWatchNotifications, unwatchJob, watchJob, watchMessage, type WatchedJob } from './job-watch';

const job = (id: string, state = 'RUNNING'): WatchedJob => ({ id, title: id, state, at: 1 });

describe('watched jobs', () => {
    it('watches newest first and does not duplicate an id', () => {
        expect(watchJob([job('a')], { id: 'b', title: 'b', state: 'RUNNING' }, 2).map((entry) => entry.id)).toEqual(['b', 'a']);
        expect(watchJob([job('a')], { id: 'a', title: 'new', state: 'RUNNING' }, 3).map((entry) => entry.title)).toEqual(['new']);
        expect(unwatchJob([job('a'), job('b')], 'a').map((entry) => entry.id)).toEqual(['b']);
    });

    it('announces terminal and waiting states once, and records the new snapshot', () => {
        const { notify, next } = collectWatchNotifications([job('a'), job('b'), job('c')], new Map([['a', 'SUCCEEDED'], ['b', 'RUNNING'], ['c', 'WAITING_FOR_INPUT']]));
        expect(notify.map((entry) => entry.id)).toEqual(['a', 'c']);
        expect(next.map((entry) => entry.state)).toEqual(['SUCCEEDED', 'RUNNING', 'WAITING_FOR_INPUT']);
        expect(collectWatchNotifications(next, new Map([['a', 'SUCCEEDED']])).notify).toEqual([]);
    });

    it('words the outcome', () => {
        expect(watchMessage('SUCCEEDED')).toMatch(/succeeded/);
        expect(watchMessage('WAITING_FOR_INPUT')).toMatch(/answer/);
        expect(watchMessage('FAILED')).toMatch(/failed/);
    });
});
