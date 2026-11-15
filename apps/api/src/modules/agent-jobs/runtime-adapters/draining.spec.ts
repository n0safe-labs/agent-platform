import { describe, expect, it } from 'vitest';
import { WorkerDrain } from './draining';

describe('WorkerDrain', () => {
    it('accepts work, drains in-flight work, then becomes drained', () => {
        const drain = new WorkerDrain('worker-1');
        expect(drain.acquire('task-a')).toEqual({ ok: true, taskId: 'task-a' });
        expect(drain.acquire('task-b')).toEqual({ ok: true, taskId: 'task-b' });
        expect(drain.inFlight).toBe(2);

        expect(drain.beginDrain()).toBe('draining');
        expect(drain.state).toBe('draining');
        expect(drain.acquire('task-c')).toEqual({ ok: false, reason: 'draining' });

        expect(drain.release('task-c')).toBe(false);
        expect(drain.release('task-a')).toBe(true);
        expect(drain.state).toBe('draining');
        expect(drain.release('task-b')).toBe(true);
        expect(drain.state).toBe('drained');
        expect(drain.inFlight).toBe(0);
        expect(drain.acquire('task-d')).toEqual({ ok: false, reason: 'drained' });
    });

    it('goes straight to drained when nothing is in flight and is idempotent', () => {
        const drain = new WorkerDrain('worker-2');
        expect(drain.beginDrain()).toBe('drained');
        expect(drain.beginDrain()).toBe('drained');
        expect(drain.snapshot()).toEqual({ workerId: 'worker-2', state: 'drained', inFlight: 0, tasks: [] });
    });

    it('rejects duplicate task ids and never goes below zero', () => {
        const drain = new WorkerDrain('worker-3');
        expect(drain.acquire('task')).toEqual({ ok: true, taskId: 'task' });
        expect(drain.acquire('task')).toEqual({ ok: false, reason: 'duplicate-task' });
        expect(drain.release('task')).toBe(true);
        expect(drain.release('task')).toBe(false);
        expect(drain.inFlight).toBe(0);
    });
});
