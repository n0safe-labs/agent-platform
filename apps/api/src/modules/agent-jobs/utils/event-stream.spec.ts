import { describe, expect, it } from 'vitest';
import type { LiveAgentJobEvent } from '../services/agent-job-events.service';
import { attachJobEventStream, resolveCursor, type JobEventSource } from './event-stream';

const ev = (seq: number): LiveAgentJobEvent => ({
    id: `e${seq}`,
    seq,
    type: 't',
    level: 'info',
    message: null,
    payload: null,
    createdAt: new Date(0).toISOString(),
});

/** In-memory source whose `history` can be paused to inject races. */
function fakeSource(initial: number[]) {
    const store = initial.map(ev);
    const listeners = new Set<(e: LiveAgentJobEvent) => void>();
    let beforeHistoryReturns: (() => void) | undefined;
    const source: JobEventSource = {
        async history(_job, after = 0, limit = 200) {
            const rows = store.filter((e) => e.seq > after).slice(0, limit);
            beforeHistoryReturns?.();
            return rows;
        },
        subscribe(_job, listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    return {
        source,
        listeners,
        append: (seq: number, notify = true) => {
            const e = ev(seq);
            store.push(e);
            if (notify) listeners.forEach((l) => l(e));
        },
        raceDuringHistory: (fn: () => void) => (beforeHistoryReturns = fn),
    };
}

describe('attachJobEventStream', () => {
    it('replays the backlog after the cursor, then streams live events in order', async () => {
        const s = fakeSource([1, 2, 3]);
        const got: number[] = [];
        await attachJobEventStream({ source: s.source, jobId: 'j', afterSeq: 1, write: (e) => got.push(e.seq) });
        s.append(4);
        s.append(5);
        expect(got).toEqual([2, 3, 4, 5]);
    });

    it('loses nothing when an event is emitted while the backlog is being read (no gap)', async () => {
        const s = fakeSource([1, 2]);
        const got: number[] = [];
        let fired = false;
        s.raceDuringHistory(() => {
            if (fired) return;
            fired = true;
            s.append(3); // persisted AND broadcast between the backlog query and going live
        });
        await attachJobEventStream({ source: s.source, jobId: 'j', afterSeq: 0, write: (e) => got.push(e.seq) });
        expect(got).toEqual([1, 2, 3]);
    });

    it('never emits duplicates or out-of-order events', async () => {
        const s = fakeSource([1, 2]);
        const got: number[] = [];
        s.raceDuringHistory(() => {
            // seq 2 is already in the backlog and is also broadcast again; seq 4 arrives before 3.
            s.listeners.forEach((l) => {
                l(ev(2));
                l(ev(4));
                l(ev(3));
            });
        });
        await attachJobEventStream({ source: s.source, jobId: 'j', afterSeq: 0, write: (e) => got.push(e.seq) });
        expect(got).toEqual([...new Set(got)].sort((a, b) => a - b));
        expect(got.slice(0, 2)).toEqual([1, 2]);
    });

    it('pages through a backlog larger than a single query', async () => {
        const s = fakeSource(Array.from({ length: 1234 }, (_, i) => i + 1));
        const got: number[] = [];
        await attachJobEventStream({ source: s.source, jobId: 'j', afterSeq: 0, write: (e) => got.push(e.seq), pageSize: 500 });
        expect(got).toHaveLength(1234);
        expect(got[1233]).toBe(1234);
    });

    it('unsubscribes when it is told to', async () => {
        const s = fakeSource([1]);
        const stop = await attachJobEventStream({ source: s.source, jobId: 'j', afterSeq: 0, write: () => undefined });
        expect(s.listeners.size).toBe(1);
        stop();
        expect(s.listeners.size).toBe(0);
    });

    it('unsubscribes and rethrows when the backlog cannot be read', async () => {
        const s = fakeSource([1]);
        s.source.history = async () => {
            throw new Error('db down');
        };
        await expect(attachJobEventStream({ source: s.source, jobId: 'j', afterSeq: 0, write: () => undefined })).rejects.toThrow('db down');
        expect(s.listeners.size).toBe(0);
    });
});

describe('resolveCursor', () => {
    it('prefers explicit afterSeq, then Last-Event-ID, then 0', () => {
        expect(resolveCursor('7', '3')).toBe(7);
        expect(resolveCursor(undefined, '3')).toBe(3);
        expect(resolveCursor(undefined, ['9'])).toBe(9);
        expect(resolveCursor(undefined, undefined)).toBe(0);
        expect(resolveCursor('garbage', 'also-garbage')).toBe(0);
        expect(resolveCursor('-5', undefined)).toBe(0);
    });
});
