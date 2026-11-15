import { describe, expect, it } from 'vitest';
import { JobSideEffectLedger, sideEffectKey } from './side-effects';

function setup(options: { maxAttempts?: number; retryDelayMs?: number } = {}) {
    let now = 1_000;
    const ledger = new JobSideEffectLedger({ clock: () => now, retryDelayMs: 500, ...options });
    return { ledger, advance: (ms: number) => (now += ms) };
}

describe('JobSideEffectLedger', () => {
    it('derives a stable key from job, kind and payload', () => {
        const first = sideEffectKey('job-1', 'github:comment', { body: 'hi', path: 'a.ts' });
        const reordered = sideEffectKey('job-1', 'github:comment', { path: 'a.ts', body: 'hi' });
        expect(first).toBe(reordered);
        expect(sideEffectKey('job-2', 'github:comment', { body: 'hi', path: 'a.ts' })).not.toBe(first);
        expect(sideEffectKey('job-1', 'github:pr', { body: 'hi', path: 'a.ts' })).not.toBe(first);
        expect(sideEffectKey('job-1', 'github:comment', { body: 'hello', path: 'a.ts' })).not.toBe(first);
        expect(() => sideEffectKey('', 'kind', {})).toThrow(/jobId/);
        expect(() => sideEffectKey('job', '', {})).toThrow(/kind/);
    });

    it('turns the first begin into an acquire and the applied one into a replay', () => {
        const { ledger } = setup();
        const begin = ledger.begin('job-1', 'email', { to: 'a@b.c' });
        expect(begin).toMatchObject({ status: 'acquired', jobId: 'job-1', kind: 'email' });
        expect(begin.record).toMatchObject({ status: 'pending', attempts: 1 });

        ledger.markApplied('job-1', 'email', { to: 'a@b.c' }, { messageId: 'm-1' });
        expect(ledger.begin('job-1', 'email', { to: 'a@b.c' })).toMatchObject({
            status: 'replayed',
            record: { status: 'applied', result: { messageId: 'm-1' } },
        });
        expect(ledger.status('job-1', 'email', { to: 'a@b.c' })?.status).toBe('applied');
        expect(ledger.status('job-1', 'email', { to: 'other@b.c' })).toBeUndefined();
    });

    it('reports an in-flight effect without reacquiring it', () => {
        const { ledger } = setup();
        ledger.begin('job-1', 'pr', { branch: 'x' });
        expect(ledger.begin('job-1', 'pr', { branch: 'x' })).toMatchObject({
            status: 'in-flight',
            record: { attempts: 1 },
        });
    });

    it('retries a failed effect after the delay and gives up at the cap', () => {
        const { ledger, advance } = setup({ maxAttempts: 2 });
        ledger.begin('job', 'comment', { id: 1 });
        ledger.markFailed('job', 'comment', { id: 1 }, 'network');

        expect(ledger.begin('job', 'comment', { id: 1 })).toMatchObject({
            status: 'retry-denied',
            retryAfterMs: 500,
        });
        advance(500);
        expect(ledger.begin('job', 'comment', { id: 1 })).toMatchObject({
            status: 'acquired',
            record: { attempts: 2 },
        });
        ledger.markFailed('job', 'comment', { id: 1 }, 'network again');
        expect(ledger.begin('job', 'comment', { id: 1 })).toMatchObject({
            status: 'retry-denied',
            retryAfterMs: 0,
            record: { attempts: 2, status: 'failed' },
        });
    });

    it('counts records by status and exposes entries', () => {
        const { ledger } = setup();
        ledger.begin('j1', 'a', {});
        ledger.markApplied('j1', 'a', {});
        ledger.begin('j1', 'b', {});
        ledger.markFailed('j1', 'b', {}, 'boom');
        ledger.begin('j1', 'c', {});

        expect(ledger.counts()).toEqual({ pending: 1, applied: 1, failed: 1 });
        expect(ledger.entries()).toHaveLength(3);
        expect(new Set(ledger.entries().map((record) => record.key)).size).toBe(3);
    });

    it('rejects unknown keys and illegal transitions', () => {
        const { ledger } = setup();
        expect(() => ledger.markApplied('job', 'kind', {})).toThrow(/unknown/);
        expect(() => ledger.markFailed('job', 'kind', {}, 'x')).toThrow(/unknown/);

        ledger.begin('job', 'kind', {});
        ledger.markApplied('job', 'kind', {});
        expect(() => ledger.markFailed('job', 'kind', {}, 'late')).toThrow(/applied/);
    });

    it('keys nested payloads deterministically', () => {
        const a = sideEffectKey('job', 'k', { nested: { b: 2, a: [1, { y: 2, x: 1 }] } });
        const b = sideEffectKey('job', 'k', { nested: { a: [1, { x: 1, y: 2 }], b: 2 } });
        expect(a).toBe(b);
    });
});
