import { describe, expect, it } from 'vitest';
import { DeadLetterQueue } from './dead-letter-queue';

function setup(capacity = 10) {
    let now = 5_000;
    const queue = new DeadLetterQueue<{ id: string }>({ clock: () => now, capacity });
    return { queue, advance: (ms: number) => (now += ms) };
}

describe('DeadLetterQueue', () => {
    it('parks entries and returns them for inspection', () => {
        const { queue } = setup();
        const result = queue.enqueue({ topic: 'jobs', payload: { id: 'j1' }, reason: 'max-attempts', error: 'boom', attempts: 5 });
        expect(result.status).toBe('accepted');
        const entry = result.status === 'accepted' ? result.entry : undefined;
        expect(entry).toMatchObject({ topic: 'jobs', reason: 'max-attempts', attempts: 5, status: 'parked' });
        expect(queue.inspect(entry!.id)).toBe(entry);
        expect(queue.list()).toHaveLength(1);
        expect(queue.size()).toBe(1);
        expect(queue.parkedCount()).toBe(1);
    });

    it('dedupes by topic+key until the entry is discarded', () => {
        const { queue } = setup();
        queue.enqueue({ topic: 'jobs', dedupeKey: 'd1', payload: { id: 'j1' }, reason: 'x' });
        const duplicate = queue.enqueue({ topic: 'jobs', dedupeKey: 'd1', payload: { id: 'j2' }, reason: 'y' });
        expect(duplicate.status).toBe('duplicate');
        expect(duplicate.status === 'duplicate' && duplicate.entry.payload.id).toBe('j1');
        expect(queue.size()).toBe(1);

        const [entry] = queue.list();
        expect(queue.discard(entry.id)).toBe(true);
        expect(queue.size()).toBe(0);
        expect(queue.enqueue({ topic: 'jobs', dedupeKey: 'd1', payload: { id: 'j2' }, reason: 'y' }).status).toBe('accepted');
    });

    it('replays once and refuses a second replay', () => {
        const { queue, advance } = setup();
        const result = queue.enqueue({ topic: 'jobs', payload: { id: 'j1' }, reason: 'x' });
        const id = result.status === 'accepted' ? result.entry.id : '';

        advance(10);
        const replay = queue.replay(id);
        expect(replay.status).toBe('replayed');
        expect(replay.status === 'replayed' && replay.entry.replayedAt).toBe(5_010);
        expect(queue.replay(id).status).toBe('already-replayed');
        expect(queue.replay('missing')).toEqual({ status: 'missing' });
        expect(queue.parkedCount()).toBe(0);
    });

    it('replays all parked entries, optionally filtered by topic', () => {
        const { queue } = setup();
        queue.enqueue({ topic: 'jobs', payload: { id: 'j1' }, reason: 'x' });
        queue.enqueue({ topic: 'runs', payload: { id: 'r1' }, reason: 'x' });
        queue.enqueue({ topic: 'jobs', payload: { id: 'j2' }, reason: 'x' });

        expect(queue.replayAll('jobs').map((entry) => entry.topic)).toEqual(['jobs', 'jobs']);
        expect(queue.parkedCount()).toBe(1);
        expect(queue.replayAll()).toHaveLength(1);
        expect(queue.parkedCount()).toBe(0);
    });

    it('stays bounded by evicting the oldest parked entry', () => {
        const { queue, advance } = setup(2);
        const first = queue.enqueue({ topic: 'jobs', payload: { id: 'j1' }, reason: 'x' });
        advance(1);
        queue.enqueue({ topic: 'jobs', payload: { id: 'j2' }, reason: 'x' });
        advance(1);

        const third = queue.enqueue({ topic: 'jobs', payload: { id: 'j3' }, reason: 'x' });
        expect(third.status).toBe('accepted');
        expect(third.status === 'accepted' && third.evicted?.payload.id).toBe('j1');
        expect(queue.size()).toBe(2);
        expect(queue.isFull()).toBe(true);
        expect(queue.list().map((entry) => entry.payload.id)).toEqual(['j2', 'j3']);
        expect(first.status === 'accepted' && queue.inspect(first.entry.id)).toBeUndefined();
    });

    it('prefers evicting a parked entry over a replayed one', () => {
        const { queue } = setup(2);
        const parked = queue.enqueue({ topic: 'jobs', payload: { id: 'j1' }, reason: 'x' });
        const replayed = queue.enqueue({ topic: 'jobs', payload: { id: 'j2' }, reason: 'x' });
        queue.replay(replayed.status === 'accepted' ? replayed.entry.id : '');
        queue.enqueue({ topic: 'jobs', payload: { id: 'j3' }, reason: 'x' });
        expect(queue.inspect(parked.status === 'accepted' ? parked.entry.id : '')).toBeUndefined();
        expect(queue.size()).toBe(2);
    });

    it('validates topics', () => {
        const { queue } = setup();
        expect(() => queue.enqueue({ topic: '', payload: { id: '' }, reason: 'x' })).toThrow(/topic/);
    });
});
