import { describe, expect, it } from 'vitest';
import { GracefulShutdown } from './shutdown';

function setup(options: { drainTimeoutMs?: number; checkpointTimeoutMs?: number } = {}) {
    let now = 1_000;
    const shutdown = new GracefulShutdown({ clock: () => now, drainTimeoutMs: 1_000, checkpointTimeoutMs: 500, ...options });
    return { shutdown, advance: (ms: number) => (now += ms) };
}

describe('GracefulShutdown', () => {
    it('starts running and accepting work', () => {
        const { shutdown } = setup();
        expect(shutdown.snapshot()).toEqual({
            phase: 'running',
            accepting: true,
            inFlight: 0,
            startedAt: undefined,
            drainDeadlineAt: undefined,
            checkpointDeadlineAt: undefined,
            remainingMs: 0,
            forced: false,
        });
        expect(shutdown.canAccept()).toBe(true);
    });

    it('stops accepting and sets the drain deadline on begin', () => {
        const { shutdown, advance } = setup();
        advance(250);
        expect(shutdown.begin()).toEqual({
            phase: 'draining',
            accepting: false,
            inFlight: 0,
            startedAt: 1_250,
            drainDeadlineAt: 2_250,
            checkpointDeadlineAt: undefined,
            remainingMs: 1_000,
            forced: false,
        });
        expect(shutdown.canAccept()).toBe(false);
        expect(shutdown.begin().phase).toBe('draining');
    });

    it('waits for in-flight work, then moves to checkpointing', () => {
        const { shutdown, advance } = setup();
        shutdown.begin();
        shutdown.arrive();
        shutdown.arrive();
        expect(shutdown.snapshot().inFlight).toBe(2);

        expect(shutdown.leave().phase).toBe('draining');
        advance(100);
        expect(shutdown.leave()).toMatchObject({
            phase: 'checkpointing',
            inFlight: 0,
            checkpointDeadlineAt: 1_600,
            remainingMs: 500,
        });
    });

    it('drains after the checkpoint is saved', () => {
        const { shutdown } = setup();
        shutdown.begin();
        expect(shutdown.checkpointSaved().phase).toBe('drained');
        expect(shutdown.snapshot()).toMatchObject({ accepting: false, forced: false, remainingMs: 0 });
    });

    it('refuses to checkpoint while work is still in flight', () => {
        const { shutdown } = setup();
        shutdown.begin();
        shutdown.arrive();
        expect(shutdown.checkpointSaved().phase).toBe('draining');
        shutdown.leave();
        expect(shutdown.snapshot().phase).toBe('checkpointing');
        expect(shutdown.checkpointSaved().phase).toBe('drained');
    });

    it('forces a stop when the drain deadline expires with work in flight', () => {
        const { shutdown, advance } = setup();
        shutdown.begin();
        shutdown.arrive();
        advance(999);
        expect(shutdown.tick().phase).toBe('draining');
        advance(1);
        expect(shutdown.tick()).toMatchObject({ phase: 'forced', forced: true, inFlight: 1, remainingMs: 0 });
        expect(shutdown.canAccept()).toBe(false);
        expect(shutdown.force().phase).toBe('forced');
    });

    it('forces a stop when checkpointing misses its deadline', () => {
        const { shutdown, advance } = setup();
        shutdown.begin();
        expect(shutdown.tick().phase).toBe('checkpointing');

        advance(499);
        expect(shutdown.tick().phase).toBe('checkpointing');
        advance(1);
        expect(shutdown.tick().phase).toBe('forced');
    });

    it('ignores arrive during shutdown phases and clamps leave at zero', () => {
        const { shutdown } = setup();
        shutdown.begin();
        shutdown.leave();
        expect(shutdown.snapshot().inFlight).toBe(0);
        expect(shutdown.snapshot().phase).toBe('checkpointing');
        shutdown.arrive();
        expect(shutdown.snapshot().inFlight).toBe(0);
    });

    it('validates timeouts', () => {
        expect(() => setup({ drainTimeoutMs: 0 })).toThrow(/drainTimeoutMs/);
        expect(() => setup({ checkpointTimeoutMs: 0 })).toThrow(/checkpointTimeoutMs/);
    });
});
