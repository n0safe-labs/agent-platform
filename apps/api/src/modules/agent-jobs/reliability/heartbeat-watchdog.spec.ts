import { describe, expect, it } from 'vitest';
import { HeartbeatWatchdog } from './heartbeat-watchdog';

function setup() {
    let now = 1_000;
    const watchdog = new HeartbeatWatchdog({ clock: () => now, suspectAfterMs: 100, lostAfterMs: 300 });
    return { watchdog, advance: (ms: number) => (now += ms) };
}

describe('HeartbeatWatchdog', () => {
    it('reports healthy, suspect and lost as silence grows', () => {
        const { watchdog, advance } = setup();
        watchdog.beat('worker-a');

        advance(50);
        expect(watchdog.inspect('worker-a')).toMatchObject({
            state: 'healthy',
            escalation: 0,
            silentForMs: 50,
            nextEscalationInMs: 50,
        });

        advance(50);
        expect(watchdog.inspect('worker-a')).toMatchObject({
            state: 'suspect',
            escalation: 1,
            silentForMs: 100,
            nextEscalationInMs: 200,
        });

        advance(200);
        expect(watchdog.inspect('worker-a')).toMatchObject({
            state: 'lost',
            escalation: 2,
            silentForMs: 300,
            nextEscalationInMs: 0,
        });
    });

    it('emits each transition once and reports recovery', () => {
        const { watchdog, advance } = setup();
        watchdog.beat('w');
        expect(watchdog.sweep()).toEqual([]);

        advance(100);
        expect(watchdog.sweep()).toEqual([{ workerId: 'w', from: 'healthy', to: 'suspect', silentForMs: 100 }]);
        expect(watchdog.sweep()).toEqual([]);

        advance(200);
        expect(watchdog.sweep()).toEqual([{ workerId: 'w', from: 'suspect', to: 'lost', silentForMs: 300 }]);

        watchdog.beat('w');
        expect(watchdog.sweep()).toEqual([{ workerId: 'w', from: 'lost', to: 'healthy', silentForMs: 0 }]);
    });

    it('accepts explicit beat timestamps and tracks many workers', () => {
        const { watchdog, advance } = setup();
        watchdog.beat('a', 900);
        watchdog.beat('b');
        advance(150);

        expect(watchdog.inspect('a')).toMatchObject({ state: 'suspect', lastBeatAt: 900, silentForMs: 250 });
        expect(watchdog.inspect('b')).toMatchObject({ state: 'suspect', lastBeatAt: 1_000, silentForMs: 150 });
        expect(watchdog.workers().map((worker) => worker.workerId)).toEqual(['a', 'b']);

        expect(watchdog.remove('a')).toBe(true);
        expect(watchdog.remove('a')).toBe(false);
        expect(watchdog.inspect('a')).toBeUndefined();
        expect(watchdog.inspect('unknown')).toBeUndefined();
    });

    it('validates worker ids and thresholds', () => {
        const { watchdog } = setup();
        expect(() => watchdog.beat('')).toThrow(/worker id/);
        expect(() => new HeartbeatWatchdog({ suspectAfterMs: 300, lostAfterMs: 100 })).toThrow(/lostAfterMs/);
        expect(() => new HeartbeatWatchdog({ suspectAfterMs: 0 })).toThrow(/suspectAfterMs/);
    });
});
