import { describe, expect, it, vi } from 'vitest';
import { MAX_WARM_POOL, WarmPool, leaseWarmWorker, warmPoolSize, warmPoolImage, type WarmWorkerEntry } from './warm-pool';

const entry = (id: string, image = 'agent-platform-worker:native'): WarmWorkerEntry => ({ id, image, createdAt: 0 });

describe('warm pool size', () => {
    it('is off unless AGENT_WARM_POOL is a number, and never above the ceiling', () => {
        expect(warmPoolSize({})).toBe(0);
        expect(warmPoolSize({ AGENT_WARM_POOL: '' })).toBe(0);
        expect(warmPoolSize({ AGENT_WARM_POOL: 'no' })).toBe(0);
        expect(warmPoolSize({ AGENT_WARM_POOL: '-1' })).toBe(0);
        expect(warmPoolSize({ AGENT_WARM_POOL: '3' })).toBe(3);
        expect(warmPoolSize({ AGENT_WARM_POOL: '99' })).toBe(MAX_WARM_POOL);
    });

    it('pools native workers by default', () => {
        expect(warmPoolImage({})).toBe('agent-platform-worker:native');
        expect(warmPoolImage({ AGENT_WORKER_IMAGE_NATIVE: 'registry.example.com/w:native' })).toBe('registry.example.com/w:native');
    });
});

describe('leasing', () => {
    it('takes only a worker pre-created for the same image', () => {
        const entries = [entry('a', 'one:1'), entry('b', 'two:2')];
        const { entry: leased, rest } = leaseWarmWorker(entries, 'two:2');
        expect(leased?.id).toBe('b');
        expect(rest.map((worker) => worker.id)).toEqual(['a']);
        expect(leaseWarmWorker(entries, 'three:3')).toEqual({ entry: null, rest: entries });
    });

    it('keeps the pool topped up and never hands the same worker out twice', async () => {
        const created: string[] = [];
        const removed: string[] = [];
        const pool = new WarmPool({
            createWarmWorker: async (_image, name) => {
                created.push(name);
                return { id: `warm-${created.length}` };
            },
            removeWorker: async (id) => {
                removed.push(id);
            },
            env: () => ({ AGENT_WARM_POOL: '2', AGENT_WORKER_IMAGE_NATIVE: 'w:1' }),
        });

        await pool.ensure();
        expect(pool.list()).toHaveLength(2);
        expect(pool.list().every((worker) => worker.state === 'idle')).toBe(true);

        const first = await pool.lease('w:1');
        expect(first?.image).toBe('w:1');
        expect(removed).toEqual([first?.id]);

        // The leased worker is not available again: a job that ran in it is never reused.
        const second = await pool.lease('w:1');
        expect(second?.id).not.toBe(first?.id);
        expect(await pool.lease('w:1')).toBeNull();
        expect(await pool.lease('another:tag')).toBeNull();

        // The next job start refills the pool, so a warm worker is ready for the job after it.
        await pool.ensure();
        expect(pool.list()).toHaveLength(2);
    });

    it('applies a scheduler plan: recycle what it stops, create what it starts', async () => {
        const removed: string[] = [];
        let counter = 0;
        const pool = new WarmPool({
            createWarmWorker: async (_image, name) => {
                counter += 1;
                return { id: name || `warm-${counter}` };
            },
            removeWorker: async (id) => {
                removed.push(id);
            },
            env: () => ({ AGENT_WARM_POOL: '1' }),
        });
        await pool.ensure();
        const [idle] = pool.list();
        await pool.applyPlan({ start: 2, stop: [idle.id] });
        expect(removed).toEqual([idle.id]);
        expect(pool.list()).toHaveLength(2);
    });

    it('does nothing when the pool is disabled', async () => {
        const createWarmWorker = vi.fn(async () => ({ id: 'warm' }));
        const pool = new WarmPool({ createWarmWorker, removeWorker: async () => undefined, env: () => ({}) });
        await pool.ensure();
        expect(createWarmWorker).not.toHaveBeenCalled();
        expect(await pool.lease('w:1')).toBeNull();
    });

    it('a pool that cannot create workers never fails the caller', async () => {
        const pool = new WarmPool({
            createWarmWorker: async () => {
                throw new Error('engine down');
            },
            removeWorker: async () => undefined,
            env: () => ({ AGENT_WARM_POOL: '2' }),
        });
        await expect(pool.ensure()).resolves.toBeUndefined();
        expect(pool.list()).toEqual([]);
    });
});
