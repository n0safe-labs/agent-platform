import { describe, expect, it } from 'vitest';
import { SideEffectLedger } from './idempotency-ledger';

function setup(options: { maxAttempts?: number; retryDelayMs?: number } = {}) {
    let now = 1_000;
    const ledger = new SideEffectLedger({ clock: () => now, retryDelayMs: 500, ...options });
    return { ledger, advance: (ms: number) => (now += ms) };
}

describe('SideEffectLedger', () => {
    it('acquires a fresh key and replays an applied one', () => {
        const { ledger } = setup();
        expect(ledger.begin('pr:42').status).toBe('acquired');
        expect(ledger.get('pr:42')).toMatchObject({ status: 'pending', attempts: 1 });
        ledger.succeed('pr:42', { url: 'https://example.com/pr/42' });
        expect(ledger.begin('pr:42')).toMatchObject({
            status: 'replayed',
            record: { status: 'applied', attempts: 1, result: { url: 'https://example.com/pr/42' } },
        });
    });

    it('reports an in-flight key without advancing it', () => {
        const { ledger } = setup();
        ledger.begin('k');
        expect(ledger.begin('k')).toMatchObject({ status: 'in-flight', record: { status: 'pending', attempts: 1 } });
    });

    it('denies retry until the delay passes, then reacquires with an incremented attempt', () => {
        const { ledger, advance } = setup();
        ledger.begin('k');
        ledger.fail('k', 'network');
        expect(ledger.get('k')).toMatchObject({ status: 'failed', error: 'network', attempts: 1 });

        expect(ledger.begin('k')).toMatchObject({ status: 'retry-denied', retryAfterMs: 500 });
        advance(500);
        expect(ledger.begin('k')).toMatchObject({ status: 'acquired', record: { status: 'pending', attempts: 2, error: undefined } });
        ledger.succeed('k');
        expect(ledger.get('k')?.status).toBe('applied');
    });

    it('stops retrying after maxAttempts', () => {
        const { ledger, advance } = setup({ maxAttempts: 2 });
        ledger.begin('k');
        ledger.fail('k', 'boom');
        advance(500);
        ledger.begin('k');
        ledger.fail('k', 'boom');
        advance(500);
        expect(ledger.begin('k')).toMatchObject({ status: 'retry-denied', retryAfterMs: 0, record: { attempts: 2, status: 'failed' } });
    });

    it('keeps succeed idempotent and refuses illegal transitions', () => {
        const { ledger } = setup();
        ledger.begin('k');
        const applied = ledger.succeed('k', 1);
        expect(ledger.succeed('k', 2)).toBe(applied);
        expect(() => ledger.fail('k', 'late')).toThrow(/applied/);
        expect(() => ledger.succeed('missing')).toThrow(/unknown/);
        expect(() => ledger.fail('missing', 'x')).toThrow(/unknown/);
        expect(() => ledger.begin('')).toThrow(/key/);
    });

    it('lists entries in insertion order', () => {
        const { ledger } = setup();
        ledger.begin('a');
        ledger.begin('b');
        expect(ledger.entries().map((record) => record.key)).toEqual(['a', 'b']);
    });
});
