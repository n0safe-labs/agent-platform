/**
 * Run one operation through the existing retry policy and circuit breaker, and report every attempt.
 *
 * Idempotency is the caller's promise: an operation that already produced a side effect (a tool call, a turn that
 * started tools) must pass `idempotent: false` and is then attempted exactly once, whatever the failure class.
 * The breaker still learns from it, but a permanent caller error (4xx) never opens it.
 */

import { CircuitBreaker, type BreakerSnapshot, type BreakerState } from './circuit-breaker';
import { RetryPolicy, type FailureClass, type RetryReason } from './retry-policy';

export type GuardedReason = RetryReason | 'breaker-open' | 'non-idempotent';
export type GuardedOutcome = 'ok' | 'error' | 'breaker-open';

export interface AttemptRecord {
    attempt: number;
    durationMs: number;
    outcome: 'ok' | 'error';
    failureClass?: FailureClass;
}

export interface RetryRecord {
    attempt: number;
    delayMs: number;
    failureClass: FailureClass;
    reason: RetryReason;
}

export interface GuardedCallOptions<T> {
    operation: (attempt: number) => Promise<T>;
    retry?: RetryPolicy;
    breaker?: CircuitBreaker;
    /** Default true. False means "at most once": the call is never replayed. */
    idempotent?: boolean;
    now?: () => number;
    sleep?: (delayMs: number) => Promise<void>;
    onRetry?: (record: RetryRecord) => void | Promise<void>;
}

export interface GuardedCallResult<T> {
    outcome: GuardedOutcome;
    value?: T;
    error?: unknown;
    attempts: AttemptRecord[];
    failureClass?: FailureClass;
    reason?: GuardedReason;
    breaker: BreakerSnapshot;
    durationMs: number;
    /** Set when the breaker denied the call. */
    retryAfterMs?: number;
}

const CLOSED: BreakerSnapshot = { state: 'closed', failures: 0, halfOpenSuccesses: 0, halfOpenCalls: 0, retryAfterMs: 0 };

export async function callGuarded<T>(options: GuardedCallOptions<T>): Promise<GuardedCallResult<T>> {
    const now = options.now ?? Date.now;
    const sleep = options.sleep ?? defaultSleep;
    const retry = options.retry ?? new RetryPolicy();
    const breaker = options.breaker;
    const idempotent = options.idempotent ?? true;
    const startedAt = now();
    const attempts: AttemptRecord[] = [];

    const permit = breaker?.allow();
    if (permit && !permit.allowed) {
        return {
            outcome: 'breaker-open',
            attempts,
            reason: 'breaker-open',
            breaker: breaker?.snapshot() ?? CLOSED,
            durationMs: Math.max(0, now() - startedAt),
            retryAfterMs: permit.retryAfterMs,
        };
    }

    for (let attempt = 1; ; attempt += 1) {
        const attemptStart = now();
        try {
            const value = await options.operation(attempt);
            attempts.push({ attempt, durationMs: Math.max(0, now() - attemptStart), outcome: 'ok' });
            breaker?.recordSuccess();
            return {
                outcome: 'ok',
                value,
                attempts,
                breaker: breaker?.snapshot() ?? CLOSED,
                durationMs: Math.max(0, now() - startedAt),
            };
        } catch (error) {
            const failureClass = retry.classify(error);
            attempts.push({ attempt, durationMs: Math.max(0, now() - attemptStart), outcome: 'error', failureClass });
            // A 4xx says the request is wrong, not that the provider is unhealthy: that must not open the breaker.
            if (failureClass !== 'permanent') breaker?.recordFailure();
            const decision = retry.decide({ attempt, error, elapsedMs: now() - startedAt });
            const settled: GuardedCallResult<T> = {
                outcome: 'error',
                error,
                attempts,
                failureClass,
                reason: idempotent ? decision.reason : 'non-idempotent',
                breaker: breaker?.snapshot() ?? CLOSED,
                durationMs: Math.max(0, now() - startedAt),
            };
            if (!idempotent || !decision.retry) return settled;
            await options.onRetry?.({
                attempt,
                delayMs: decision.delayMs,
                failureClass,
                reason: decision.reason,
            });
            await sleep(decision.delayMs);
        }
    }
}

/** The state a breaker moved to, for callers that only emit events on a change. */
export function breakerTransition(previous: BreakerState, next: BreakerState): boolean {
    return previous !== next;
}

function defaultSleep(delayMs: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, delayMs));
}
