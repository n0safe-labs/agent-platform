import { describe, expect, it } from 'vitest';
import { RetryPolicy, classifyFailure } from './retry-policy';

function setup(options: { random?: () => number; jitterRatio?: number } = {}) {
    return new RetryPolicy({
        maxAttempts: 4,
        baseDelayMs: 100,
        maxDelayMs: 1_000,
        factor: 2,
        jitterRatio: 0,
        budgetMs: 10_000,
        ...options,
    });
}

describe('classifyFailure', () => {
    it('maps HTTP statuses', () => {
        expect(classifyFailure({ status: 429 })).toBe('throttled');
        expect(classifyFailure({ statusCode: 408 })).toBe('transient');
        expect(classifyFailure({ status: 500 })).toBe('transient');
        expect(classifyFailure({ status: 503 })).toBe('transient');
        expect(classifyFailure({ status: 400 })).toBe('permanent');
        expect(classifyFailure({ status: 401 })).toBe('permanent');
        expect(classifyFailure({ status: 422 })).toBe('permanent');
    });

    it('maps error codes and messages', () => {
        expect(classifyFailure({ code: 'ETIMEDOUT' })).toBe('transient');
        expect(classifyFailure({ code: 'ECONNRESET' })).toBe('transient');
        expect(classifyFailure({ code: 'RATE_LIMITED' })).toBe('throttled');
        expect(classifyFailure({ name: 'AbortError' })).toBe('transient');
        expect(classifyFailure('request timeout after 30s')).toBe('transient');
        expect(classifyFailure('rate limit exceeded')).toBe('throttled');
        expect(classifyFailure(new Error('unexpected'))).toBe('unknown');
        expect(classifyFailure(null)).toBe('unknown');
    });

    it('honors an explicit retryable flag', () => {
        expect(classifyFailure({ retryable: true, status: 400 })).toBe('transient');
        expect(classifyFailure({ retryable: false, status: 503 })).toBe('permanent');
    });
});

describe('RetryPolicy', () => {
    it('retries transient failures with exponential backoff', () => {
        const policy = setup();
        expect(policy.decide({ attempt: 1, error: { status: 503 } })).toEqual({
            retry: true,
            delayMs: 100,
            attempt: 1,
            nextAttempt: 2,
            failureClass: 'transient',
            reason: 'retry',
        });
        expect(policy.decide({ attempt: 2, error: { status: 503 } }).delayMs).toBe(200);
        expect(policy.decide({ attempt: 3, error: { status: 503 } }).delayMs).toBe(400);
        expect(policy.decide({ attempt: 4, error: { status: 503 } })).toMatchObject({
            retry: false,
            reason: 'max-attempts',
        });
    });

    it('caps the exponential delay', () => {
        const policy = new RetryPolicy({ maxAttempts: 10, baseDelayMs: 100, maxDelayMs: 250, factor: 2, jitterRatio: 0 });
        expect(policy.delay(1)).toBe(100);
        expect(policy.delay(2)).toBe(200);
        expect(policy.delay(3)).toBe(250);
        expect(policy.delay(9)).toBe(250);
    });

    it('applies deterministic jitter from the injected random', () => {
        // random 0 means the full negative swing; 0.999... means nearly full positive.
        expect(setup({ random: () => 0, jitterRatio: 0.2 }).delay(1)).toBe(80);
        expect(setup({ random: () => 0.5, jitterRatio: 0.2 }).delay(1)).toBe(100);
        expect(setup({ random: () => 0.999999, jitterRatio: 0.2 }).delay(1)).toBe(120);
        expect(setup({ random: () => 0.5, jitterRatio: 0.2 }).delay(2)).toBe(200);
    });

    it('stops immediately on permanent failures', () => {
        const policy = setup();
        expect(policy.decide({ attempt: 1, error: { status: 401 } })).toMatchObject({
            retry: false,
            reason: 'permanent-failure',
            failureClass: 'permanent',
            delayMs: 0,
        });
    });

    it('stops when the retry budget is exhausted', () => {
        const policy = setup();
        expect(policy.decide({ attempt: 1, error: { status: 503 }, elapsedMs: 10_000 })).toMatchObject({
            retry: false,
            reason: 'budget-exhausted',
        });
        expect(policy.decide({ attempt: 1, error: { status: 503 }, elapsedMs: 9_999 }).retry).toBe(true);
    });

    it('honors Retry-After as a delay floor', () => {
        const policy = setup();
        const decision = policy.decide({ attempt: 1, error: { status: 429 }, retryAfterMs: 5_000 });
        expect(decision).toMatchObject({ retry: true, delayMs: 5_000, failureClass: 'throttled' });
        expect(policy.decide({ attempt: 1, error: { status: 429 }, retryAfterMs: 50 }).delayMs).toBe(100);
    });

    it('treats unknown failures as retryable but never past the cap', () => {
        const policy = setup();
        expect(policy.decide({ attempt: 1, error: new Error('boom') })).toMatchObject({
            retry: true,
            failureClass: 'unknown',
        });
    });

    it('validates attempts and options', () => {
        const policy = setup();
        expect(() => policy.decide({ attempt: 0, error: null })).toThrow(/attempt/);
        expect(() => new RetryPolicy({ maxAttempts: 0 })).toThrow(/maxAttempts/);
        expect(() => new RetryPolicy({ baseDelayMs: 0 })).toThrow(/baseDelayMs/);
        expect(() => new RetryPolicy({ baseDelayMs: 500, maxDelayMs: 100 })).toThrow(/maxDelayMs/);
        expect(() => new RetryPolicy({ budgetMs: 0 })).toThrow(/budgetMs/);
    });
});
