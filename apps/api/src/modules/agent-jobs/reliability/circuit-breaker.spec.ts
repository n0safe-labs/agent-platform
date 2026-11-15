import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from './circuit-breaker';

function setup(options: { failureThreshold?: number; successThreshold?: number; cooldownMs?: number; halfOpenMaxCalls?: number } = {}) {
    let now = 10_000;
    const breaker = new CircuitBreaker({ clock: () => now, cooldownMs: 1_000, ...options });
    return { breaker, advance: (ms: number) => (now += ms) };
}

describe('CircuitBreaker', () => {
    it('stays closed while failures stay below the threshold', () => {
        const { breaker } = setup({ failureThreshold: 3 });
        expect(breaker.allow()).toEqual({ allowed: true, state: 'closed' });
        expect(breaker.recordFailure().state).toBe('closed');
        expect(breaker.recordFailure().failures).toBe(2);
        expect(breaker.allow().allowed).toBe(true);
    });

    it('opens at the failure threshold and denies with a retry-after', () => {
        const { breaker, advance } = setup({ failureThreshold: 2, cooldownMs: 1_000 });
        breaker.recordFailure();
        expect(breaker.recordFailure()).toMatchObject({ state: 'open', openedAt: 10_000 });
        expect(breaker.allow()).toEqual({ allowed: false, state: 'open', retryAfterMs: 1_000 });
        advance(400);
        expect(breaker.allow()).toMatchObject({ allowed: false, retryAfterMs: 600 });
    });

    it('half-opens after cooldown and limits concurrent probes', () => {
        const { breaker, advance } = setup({ failureThreshold: 1, cooldownMs: 1_000, halfOpenMaxCalls: 1 });
        breaker.recordFailure();
        advance(1_000);

        expect(breaker.allow()).toEqual({ allowed: true, state: 'half-open' });
        expect(breaker.allow()).toEqual({ allowed: false, state: 'half-open', retryAfterMs: 0 });
        breaker.recordSuccess();
        expect(breaker.allow().allowed).toBe(true);
    });

    it('closes after the success threshold in half-open', () => {
        const { breaker, advance } = setup({ failureThreshold: 1, cooldownMs: 1_000, successThreshold: 2 });
        breaker.recordFailure();
        advance(1_000);

        expect(breaker.allow().state).toBe('half-open');
        expect(breaker.recordSuccess()).toMatchObject({ state: 'half-open', halfOpenSuccesses: 1 });
        expect(breaker.allow().allowed).toBe(true);
        expect(breaker.recordSuccess()).toMatchObject({
            state: 'closed',
            failures: 0,
            halfOpenSuccesses: 0,
            openedAt: undefined,
        });
        expect(breaker.allow()).toEqual({ allowed: true, state: 'closed' });
    });

    it('reopens from half-open on the first failure and restarts the cooldown', () => {
        const { breaker, advance } = setup({ failureThreshold: 1, cooldownMs: 1_000 });
        breaker.recordFailure();
        advance(1_000);
        breaker.allow();

        expect(breaker.recordFailure()).toMatchObject({ state: 'open', openedAt: 11_000 });
        expect(breaker.allow()).toMatchObject({ allowed: false, state: 'open', retryAfterMs: 1_000 });
        advance(999);
        expect(breaker.allow().allowed).toBe(false);
        advance(1);
        expect(breaker.allow()).toMatchObject({ allowed: true, state: 'half-open' });
    });

    it('resets failures on a closed-state success', () => {
        const { breaker } = setup({ failureThreshold: 3 });
        breaker.recordFailure();
        breaker.recordFailure();
        expect(breaker.recordSuccess()).toMatchObject({ state: 'closed', failures: 0 });
    });

    it('resets manually and rejects invalid options', () => {
        const { breaker } = setup({ failureThreshold: 1 });
        breaker.recordFailure();
        expect(breaker.reset()).toMatchObject({ state: 'closed', failures: 0, retryAfterMs: 0 });

        expect(() => new CircuitBreaker({ failureThreshold: 0 })).toThrow(/failureThreshold/);
        expect(() => new CircuitBreaker({ successThreshold: 0 })).toThrow(/successThreshold/);
        expect(() => new CircuitBreaker({ cooldownMs: 0 })).toThrow(/cooldownMs/);
        expect(() => new CircuitBreaker({ halfOpenMaxCalls: 0 })).toThrow(/halfOpenMaxCalls/);
    });
});
