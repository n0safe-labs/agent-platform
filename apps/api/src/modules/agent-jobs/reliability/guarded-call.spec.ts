import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from './circuit-breaker';
import { callGuarded } from './guarded-call';
import { RetryPolicy } from './retry-policy';

const policy = (overrides: Partial<ConstructorParameters<typeof RetryPolicy>[0]> = {}): RetryPolicy =>
    new RetryPolicy({ maxAttempts: 3, baseDelayMs: 100, factor: 2, jitterRatio: 0, ...overrides });

describe('callGuarded', () => {
    it('retries a transient failure with growing delays and records every attempt', async () => {
        const delays: number[] = [];
        let calls = 0;
        const result = await callGuarded({
            operation: async () => {
                calls += 1;
                if (calls < 3) throw { status: 503 };
                return 'ok';
            },
            retry: policy(),
            sleep: async (delayMs) => {
                delays.push(delayMs);
            },
        });

        expect(result.outcome).toBe('ok');
        expect(result.value).toBe('ok');
        expect(delays).toEqual([100, 200]);
        expect(result.attempts).toHaveLength(3);
        expect(result.attempts[0]).toMatchObject({ attempt: 1, outcome: 'error', failureClass: 'transient' });
    });

    it('never replays a non-idempotent call, whatever the failure class', async () => {
        let calls = 0;
        const result = await callGuarded({
            operation: async () => {
                calls += 1;
                throw { status: 500 };
            },
            retry: policy(),
            idempotent: false,
            sleep: async () => undefined,
        });

        expect(calls).toBe(1);
        expect(result).toMatchObject({ outcome: 'error', reason: 'non-idempotent', failureClass: 'transient' });
    });

    it('stops on a permanent failure without retrying', async () => {
        let calls = 0;
        const result = await callGuarded({
            operation: async () => {
                calls += 1;
                throw { status: 400 };
            },
            retry: policy(),
            sleep: async () => undefined,
        });

        expect(calls).toBe(1);
        expect(result).toMatchObject({ outcome: 'error', reason: 'permanent-failure', failureClass: 'permanent' });
    });

    it('opens the breaker after consecutive transient failures and denies the next call', async () => {
        const breaker = new CircuitBreaker({ clock: () => 1_000, failureThreshold: 2, cooldownMs: 5_000 });
        const call = () =>
            callGuarded({
                operation: async () => {
                    throw { status: 502 };
                },
                retry: policy({ maxAttempts: 1 }),
                breaker,
                sleep: async () => undefined,
            });

        await call();
        const second = await call();
        const denied = await call();

        expect(second.breaker.state).toBe('open');
        expect(denied.outcome).toBe('breaker-open');
        expect(denied.attempts).toHaveLength(0);
        expect(denied.retryAfterMs).toBe(5_000);
    });

    it('does not open the breaker on a permanent error', async () => {
        const breaker = new CircuitBreaker({ failureThreshold: 1, clock: () => 0 });
        const result = await callGuarded({
            operation: async () => {
                throw { status: 400 };
            },
            retry: policy(),
            breaker,
            sleep: async () => undefined,
        });

        expect(result.breaker.state).toBe('closed');
    });
});
