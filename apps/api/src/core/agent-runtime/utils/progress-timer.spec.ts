import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressTimer } from './progress-timer';

describe('ProgressTimer', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('times out when nothing happens for the idle window', () => {
        const seen: string[] = [];
        new ProgressTimer(1000, 10_000, (timeout) => seen.push(timeout.kind)).start();
        vi.advanceTimersByTime(1001);
        expect(seen).toEqual(['idle']);
    });

    it('keeps a busy turn alive until the hard maximum', () => {
        const seen: string[] = [];
        const timer = new ProgressTimer(1000, 5000, (timeout) => seen.push(`${timeout.kind}:${timeout.kind === 'idle' ? timeout.last : ''}`));
        timer.start();
        for (let i = 0; i < 12; i++) {
            vi.advanceTimersByTime(500);
            timer.touch('chat/toolCall');
        }
        expect(seen).toEqual(['max:']);
    });

    it('does not fire after stop()', () => {
        const seen: string[] = [];
        const timer = new ProgressTimer(1000, 2000, (timeout) => seen.push(timeout.kind));
        timer.start();
        timer.stop();
        vi.advanceTimersByTime(5000);
        expect(seen).toEqual([]);
    });
});
