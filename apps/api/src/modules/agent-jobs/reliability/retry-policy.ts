/**
 * Retry policy: classify a failure, then answer retry or stop with exponential
 * backoff, injected jitter, an attempt cap and an elapsed-time budget.
 */

export type FailureClass = 'transient' | 'throttled' | 'permanent' | 'unknown';

export type RetryReason = 'retry' | 'max-attempts' | 'permanent-failure' | 'budget-exhausted';

export interface RetryDecision {
    retry: boolean;
    delayMs: number;
    attempt: number;
    nextAttempt?: number;
    failureClass: FailureClass;
    reason: RetryReason;
}

export interface RetryPolicyOptions {
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    factor?: number;
    /** Fraction of the delay that may be added or removed; 0 disables jitter. */
    jitterRatio?: number;
    /** Injected randomness in [0, 1). */
    random?: () => number;
    /** Total time a single job may spend retrying. */
    budgetMs?: number;
}

export interface RetryInput {
    /** 1-based number of the attempt that just failed. */
    attempt: number;
    error: unknown;
    elapsedMs?: number;
    /** Server-provided Retry-After, honored as a floor. */
    retryAfterMs?: number;
}

export class RetryPolicy {
    private readonly maxAttempts: number;
    private readonly baseDelayMs: number;
    private readonly maxDelayMs: number;
    private readonly factor: number;
    private readonly jitterRatio: number;
    private readonly random: () => number;
    private readonly budgetMs: number;

    constructor(options: RetryPolicyOptions = {}) {
        this.maxAttempts = positiveInt(options.maxAttempts ?? 5, 'maxAttempts');
        this.baseDelayMs = positive(options.baseDelayMs ?? 250, 'baseDelayMs');
        this.maxDelayMs = positive(options.maxDelayMs ?? 30_000, 'maxDelayMs');
        this.factor = Math.max(1, options.factor ?? 2);
        this.jitterRatio = clamp(options.jitterRatio ?? 0.2, 0, 1);
        this.random = options.random ?? Math.random;
        this.budgetMs = positive(options.budgetMs ?? 10 * 60_000, 'budgetMs');
        if (this.maxDelayMs < this.baseDelayMs) throw new Error('maxDelayMs must be >= baseDelayMs');
    }

    classify(error: unknown): FailureClass {
        return classifyFailure(error);
    }

    decide(input: RetryInput): RetryDecision {
        if (!Number.isInteger(input.attempt) || input.attempt < 1) {
            throw new Error('attempt must be a positive integer');
        }
        const failureClass = this.classify(input.error);
        const base = { attempt: input.attempt, failureClass, delayMs: 0 };

        if (failureClass === 'permanent') {
            return { ...base, retry: false, reason: 'permanent-failure' };
        }
        if (input.attempt >= this.maxAttempts) {
            return { ...base, retry: false, reason: 'max-attempts' };
        }
        if ((input.elapsedMs ?? 0) >= this.budgetMs) {
            return { ...base, retry: false, reason: 'budget-exhausted' };
        }

        const delayMs = Math.max(this.delay(input.attempt), Math.max(0, input.retryAfterMs ?? 0));
        return {
            ...base,
            retry: true,
            delayMs,
            nextAttempt: input.attempt + 1,
            reason: 'retry',
        };
    }

    /** Exponential backoff for the delay after `attempt`, with bounded jitter. */
    delay(attempt: number): number {
        const exponential = Math.min(this.maxDelayMs, this.baseDelayMs * this.factor ** (attempt - 1));
        if (this.jitterRatio === 0) return Math.round(exponential);
        const swing = exponential * this.jitterRatio * (this.random() * 2 - 1);
        return Math.max(0, Math.round(exponential + swing));
    }
}

export function classifyFailure(error: unknown): FailureClass {
    if (error === null || error === undefined) return 'unknown';

    if (typeof error === 'string') return classifyMessage(error);

    if (typeof error === 'object') {
        const candidate = error as {
            status?: unknown;
            statusCode?: unknown;
            code?: unknown;
            name?: unknown;
            message?: unknown;
            retryable?: unknown;
        };
        if (candidate.retryable === false) return 'permanent';
        if (candidate.retryable === true) return 'transient';

        const status = numberOrUndefined(candidate.status ?? candidate.statusCode);
        if (status !== undefined) {
            if (status === 429) return 'throttled';
            if (status === 408) return 'transient';
            if (status >= 500) return 'transient';
            if (status >= 400) return 'permanent';
        }

        const code = typeof candidate.code === 'string' ? candidate.code.toUpperCase() : '';
        if (code === 'RATE_LIMIT' || code === 'RATE_LIMITED' || code === 'TOO_MANY_REQUESTS') return 'throttled';
        if (TRANSIENT_CODES.has(code)) return 'transient';

        if (candidate.name === 'AbortError') return 'transient';
        if (typeof candidate.message === 'string') return classifyMessage(candidate.message);
    }

    return 'unknown';
}

const TRANSIENT_CODES = new Set([
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'ECONNABORTED',
    'EAI_AGAIN',
    'EPIPE',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_SOCKET',
]);

function classifyMessage(message: string): FailureClass {
    const text = message.toLowerCase();
    if (text.includes('rate limit') || text.includes('too many requests')) return 'throttled';
    if (text.includes('timeout') || text.includes('timed out')) return 'transient';
    if (text.includes('temporarily unavailable') || text.includes('connection reset')) return 'transient';
    return 'unknown';
}

function numberOrUndefined(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}

function positiveInt(value: number, name: string): number {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
}
