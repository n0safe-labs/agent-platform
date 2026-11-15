import { describe, expect, it } from 'vitest';
import { ReliableOutbox } from './outbox';

function setup(options: { maxAttempts?: number; maxDepth?: number; visibilityTimeoutMs?: number } = {}) {
    let now = 1_000;
    const outbox = new ReliableOutbox<{ n: number }>({
        clock: () => now,
        visibilityTimeoutMs: 1_000,
        maxAttempts: 3,
        ...options,
    });
    return { outbox, advance: (ms: number) => (now += ms) };
}

describe('ReliableOutbox', () => {
    it('publishes once per topic+dedupe key and rejects the replay', () => {
        const { outbox } = setup();
        const first = outbox.publish({ topic: 'jobs', dedupeKey: 'job-1', payload: { n: 1 } });
        expect(first.status).toBe('enqueued');
        expect(first.status === 'enqueued' && first.message.id).toBe('msg-1');

        const again = outbox.publish({ topic: 'jobs', dedupeKey: 'job-1', payload: { n: 1 } });
        expect(again.status).toBe('duplicate');
        expect(outbox.depth()).toMatchObject({ pending: 1, total: 1 });

        const otherTopic = outbox.publish({ topic: 'runs', dedupeKey: 'job-1', payload: { n: 1 } });
        expect(otherTopic.status).toBe('enqueued');
    });

    it('rejects new work when the outbox is at max depth', () => {
        const { outbox } = setup({ maxDepth: 1 });
        expect(outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: { n: 1 } }).status).toBe('enqueued');
        expect(outbox.publish({ topic: 'jobs', dedupeKey: 'b', payload: { n: 2 } })).toEqual({
            status: 'rejected',
            reason: 'queue-full',
        });
        expect(outbox.depth().pending).toBe(1);
    });

    it('hides an in-flight message until the visibility timeout expires', () => {
        const { outbox, advance } = setup();
        const published = outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: { n: 1 } });
        const id = published.status === 'enqueued' ? published.message.id : '';

        expect(outbox.claim()).toMatchObject({ id, state: 'inflight', attempts: 1, leaseUntil: 2_000 });
        expect(outbox.claim()).toBeUndefined();

        advance(999);
        expect(outbox.claim()).toBeUndefined();
        advance(1);
        expect(outbox.claim()).toMatchObject({ id, state: 'inflight', attempts: 2 });
    });

    it('settles idempotently and never re-delivers an acked message', () => {
        const { outbox } = setup();
        const published = outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: { n: 1 } });
        const id = published.status === 'enqueued' ? published.message.id : '';
        outbox.claim();

        expect(outbox.ack(id)).toBe(true);
        expect(outbox.ack(id)).toBe(true);
        expect(outbox.ack('missing')).toBe(false);
        expect(outbox.claim()).toBeUndefined();
        expect(outbox.get(id)).toMatchObject({ state: 'acked', attempts: 1 });
        expect(outbox.depth()).toMatchObject({ acked: 1, pending: 0, inflight: 0 });
    });

    it('retries after a delay and dead-letters at the attempt cap', () => {
        const { outbox, advance } = setup({ maxAttempts: 2 });
        const published = outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: { n: 1 } });
        const id = published.status === 'enqueued' ? published.message.id : '';

        outbox.claim();
        expect(outbox.fail(id, { error: 'boom', retryAfterMs: 500 })).toMatchObject({
            state: 'pending',
            lastError: 'boom',
            visibleAt: 1_500,
            attempts: 1,
        });
        expect(outbox.claim()).toBeUndefined();
        advance(500);

        expect(outbox.claim()).toMatchObject({ attempts: 2, state: 'inflight' });
        expect(outbox.fail(id, { error: 'boom again' })).toMatchObject({ state: 'dead' });
        expect(outbox.depth()).toMatchObject({ dead: 1, pending: 0, inflight: 0 });
        expect(outbox.claim()).toBeUndefined();
    });

    it('dead-letters an expired lease once the attempt cap is spent', () => {
        const { outbox, advance } = setup({ maxAttempts: 2 });
        outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: { n: 1 } });

        outbox.claim();
        advance(1_000);
        outbox.claim();
        advance(1_000);
        expect(outbox.reclaimExpired()).toBe(1);
        expect(outbox.depth()).toMatchObject({ dead: 1, inflight: 0 });
        expect(outbox.claim()).toBeUndefined();
    });

    it('frees the dedupe key of a dead message so a replay can re-enqueue', () => {
        const { outbox } = setup({ maxAttempts: 1 });
        const published = outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: { n: 1 } });
        const message = published.status === 'enqueued' ? published.message : undefined;
        outbox.claim();
        outbox.fail(message!.id, { error: 'fatal' });
        expect(outbox.depth().dead).toBe(1);

        const drained = outbox.drainDead();
        expect(drained).toHaveLength(1);
        expect(outbox.depth().total).toBe(0);

        expect(outbox.publish({ topic: 'jobs', dedupeKey: 'a', payload: { n: 1 } }).status).toBe('enqueued');
    });

    it('honors a publish delay and prunes only old acked messages', () => {
        const { outbox, advance } = setup();
        const delayed = outbox.publish({ topic: 'jobs', dedupeKey: 'later', payload: { n: 1 }, delayMs: 2_000 });
        expect(delayed.status).toBe('enqueued');
        expect(outbox.claim()).toBeUndefined();
        advance(2_000);
        const claimed = outbox.claim();
        expect(claimed?.dedupeKey).toBe('later');

        outbox.ack(claimed!.id);
        advance(500);
        expect(outbox.pruneAcked(1_000)).toBe(0);
        advance(500);
        expect(outbox.pruneAcked(1_000)).toBe(1);
        expect(outbox.depth().total).toBe(0);
    });

    it('filters by topic and validates keys', () => {
        const { outbox } = setup();
        outbox.publish({ topic: 'a', dedupeKey: '1', payload: { n: 1 } });
        outbox.publish({ topic: 'b', dedupeKey: '1', payload: { n: 2 } });
        expect(outbox.entries('a')).toHaveLength(1);
        expect(outbox.findByDedupe('b', '1')?.topic).toBe('b');
        expect(() => outbox.publish({ topic: '', dedupeKey: 'x', payload: { n: 0 } })).toThrow(/topic/);
        expect(() => outbox.publish({ topic: 'a', dedupeKey: '', payload: { n: 0 } })).toThrow(/dedupeKey/);
    });
});
