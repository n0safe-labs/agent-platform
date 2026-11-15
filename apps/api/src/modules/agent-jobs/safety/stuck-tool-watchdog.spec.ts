import { describe, expect, it } from 'vitest';
import { StuckToolWatchdog, toolCallSignature } from './stuck-tool-watchdog';

describe('toolCallSignature', () => {
    it('is order-insensitive, stable and bounded', () => {
        expect(toolCallSignature('read', { a: 1, b: [2, 3] })).toBe(toolCallSignature('read', { b: [2, 3], a: 1 }));
        expect(toolCallSignature('read', { a: 1 })).not.toBe(toolCallSignature('read', { a: 2 }));
        expect(toolCallSignature('read', { a: 'x'.repeat(1_000) }).length).toBeLessThanOrEqual(200);
    });
});

describe('StuckToolWatchdog', () => {
    it('continues on varied successful calls', () => {
        const watchdog = new StuckToolWatchdog();
        expect(watchdog.record({ signature: 'a', durationMs: 10 }).verdict).toBe('continue');
        expect(watchdog.record({ signature: 'b', durationMs: 20 }).verdict).toBe('continue');
        expect(watchdog.record({ signature: 'c', durationMs: 30 })).toEqual({
            verdict: 'continue',
            reasons: [],
            identicalStreak: 1,
            consecutiveErrors: 0,
        });
    });

    it('warns then aborts on identical repeated calls', () => {
        const watchdog = new StuckToolWatchdog({ repeatWarn: 2, repeatAbort: 3 });
        expect(watchdog.record({ signature: 'same' }).verdict).toBe('continue');
        expect(watchdog.record({ signature: 'same' })).toMatchObject({ verdict: 'warn', reasons: ['identical-call-streak:2'], identicalStreak: 2 });
        expect(watchdog.record({ signature: 'same' })).toMatchObject({ verdict: 'abort', identicalStreak: 3 });
    });

    it('warns then aborts on consecutive errors', () => {
        const watchdog = new StuckToolWatchdog({ errorWarn: 2, errorAbort: 3, repeatWarn: 99, repeatAbort: 99 });
        watchdog.record({ signature: 'a', error: 'boom' });
        expect(watchdog.record({ signature: 'b', error: 'boom' })).toMatchObject({ verdict: 'warn', consecutiveErrors: 2 });
        expect(watchdog.record({ signature: 'c', error: 'boom' })).toMatchObject({ verdict: 'abort', consecutiveErrors: 3 });
        expect(watchdog.record({ signature: 'd' })).toMatchObject({ verdict: 'continue', consecutiveErrors: 0 });
    });

    it('warns then aborts on slow calls', () => {
        const watchdog = new StuckToolWatchdog({ durationWarnMs: 100, durationAbortMs: 200 });
        expect(watchdog.record({ signature: 'a', durationMs: 100 }).verdict).toBe('warn');
        expect(watchdog.record({ signature: 'b', durationMs: 200 })).toMatchObject({ verdict: 'abort', reasons: ['tool-duration-ms:200'] });
    });

    it('forgets observations that fall out of the window', () => {
        const watchdog = new StuckToolWatchdog({ window: 2, repeatWarn: 2, repeatAbort: 3 });
        watchdog.record({ signature: 'same' });
        watchdog.record({ signature: 'same' });
        expect(watchdog.snapshot()).toMatchObject({ verdict: 'warn', identicalStreak: 2 });
        watchdog.record({ signature: 'other' });
        expect(watchdog.snapshot()).toMatchObject({ verdict: 'continue', identicalStreak: 1 });
        expect(watchdog.record({ signature: 'same' })).toMatchObject({ verdict: 'continue', identicalStreak: 1 });
    });

    it('validates thresholds and signatures', () => {
        expect(() => new StuckToolWatchdog({ repeatWarn: 5, repeatAbort: 4 })).toThrow(/repeatAbort/);
        expect(() => new StuckToolWatchdog({ errorWarn: 5, errorAbort: 4 })).toThrow(/errorAbort/);
        expect(() => new StuckToolWatchdog().record({ signature: '' })).toThrow(/signature/);
    });
});
