import { describe, expect, it } from 'vitest';
import { HeartbeatMonitor } from './heartbeat';

function setup(options: { defaultTimeoutMs?: number; maxRecords?: number } = {}) {
    let now = 1_000;
    const monitor = new HeartbeatMonitor({ clock: () => now, ...options });
    return { monitor, advance: (ms: number) => (now += ms) };
}

describe('HeartbeatMonitor', () => {
    it('records start, heartbeat and finish', () => {
        const { monitor, advance } = setup({ defaultTimeoutMs: 1_000 });
        const started = monitor.start({ id: 'exec-1', tool: 'repo.read', jobId: 'job-1' });
        expect(started).toMatchObject({
            id: 'exec-1',
            startedAt: 1_000,
            lastHeartbeatAt: 1_000,
            timeoutMs: 1_000,
            status: 'running',
        });

        advance(400);
        expect(monitor.heartbeat('exec-1').lastHeartbeatAt).toBe(1_400);
        advance(400);
        expect(monitor.finish('exec-1')).toMatchObject({ status: 'succeeded', finishedAt: 1_800 });
        expect(monitor.get('exec-1')?.finishedAt).toBe(1_800);
    });

    it('detects stuck calls at the timeout edge and after heartbeats reset', () => {
        const { monitor, advance } = setup({ defaultTimeoutMs: 1_000 });
        monitor.start({ id: 'exec-1', tool: 'repo.read', jobId: 'job-1' });

        advance(999);
        expect(monitor.stuck()).toEqual([]);
        advance(1);
        expect(monitor.stuck().map((record) => record.id)).toEqual(['exec-1']);
        expect(monitor.isStuck('exec-1')).toBe(true);

        monitor.heartbeat('exec-1');
        expect(monitor.stuck()).toEqual([]);
        advance(1_000);
        expect(monitor.stuck()).toHaveLength(1);
    });

    it('expires stuck calls and stops reporting them', () => {
        const { monitor, advance } = setup({ defaultTimeoutMs: 100 });
        monitor.start({ id: 'exec-1', tool: 'repo.read', jobId: 'job-1' });
        advance(100);

        const expired = monitor.expire();
        expect(expired).toEqual([
            expect.objectContaining({ id: 'exec-1', status: 'timed-out', finishedAt: 1_100 }),
        ]);
        expect(monitor.stuck()).toEqual([]);
        expect(monitor.get('exec-1')?.status).toBe('timed-out');
    });

    it('validates ids, duplicate starts and finished records', () => {
        const { monitor } = setup();
        monitor.start({ id: 'exec-1', tool: 'repo.read', jobId: 'job-1' });
        expect(() => monitor.start({ id: 'exec-1', tool: 'repo.read', jobId: 'job-1' })).toThrow(/already started/);
        expect(() => monitor.start({ tool: '', jobId: 'job-1' })).toThrow(/tool/);
        expect(() => monitor.start({ tool: 't', jobId: '' })).toThrow(/jobId/);
        expect(() => monitor.start({ tool: 't', jobId: 'j', timeoutMs: 0 })).toThrow(/timeoutMs/);
        expect(() => monitor.heartbeat('missing')).toThrow(/unknown execution/);

        monitor.finish('exec-1', 'failed');
        expect(() => monitor.heartbeat('exec-1')).toThrow(/not running/);
        expect(() => monitor.finish('exec-1')).toThrow(/already failed/);
    });

    it('keeps the record set bounded', () => {
        const { monitor } = setup({ maxRecords: 2 });
        monitor.start({ id: 'a', tool: 't', jobId: 'j' });
        monitor.start({ id: 'b', tool: 't', jobId: 'j' });
        monitor.start({ id: 'c', tool: 't', jobId: 'j' });
        expect(monitor.size()).toBe(2);
        expect(monitor.get('a')).toBeUndefined();
        expect(monitor.list().map((record) => record.id)).toEqual(['b', 'c']);
    });
});
