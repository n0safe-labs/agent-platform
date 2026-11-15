/**
 * Per-tool / per-project / per-agent sliding-window rate limits.
 *
 * Multiple rules can apply to one call. All applicable buckets are checked
 * first and only committed when every bucket has capacity, so a denied call
 * never consumes quota from another bucket. Retry-after is the exact wait of
 * the first bucket that ran out.
 */

import type { Clock } from '@/modules/agent-jobs/safety/capability-token';
import { SlidingWindowRateLimiter } from '@/modules/agent-jobs/safety/rate-limiter';

export type RateLimitScope = 'tool' | 'project' | 'agent';

export interface RateLimitRule {
    scope: RateLimitScope;
    /** Specific tool id, project id or agent id. Omit to apply to every id in this scope. */
    id?: string;
    limit: number;
    windowMs: number;
}

export interface RateLimitRequest {
    tool: string;
    projectId: string;
    agentId: string;
    cost?: number;
}

export interface RateLimitBucket {
    scope: RateLimitScope;
    id: string;
    limit: number;
    remaining: number;
    retryAfterMs: number;
}

export interface RateLimitDecision {
    allowed: boolean;
    /** Milliseconds until the call may be retried; 0 when allowed. */
    retryAfterMs: number;
    /** Minimum remaining capacity across applicable buckets; null when no rule applies. */
    remaining: number | null;
    /** Set when the call was denied. */
    bucket?: RateLimitBucket;
}

interface PreparedBucket {
    key: string;
    scope: RateLimitScope;
    id: string;
    limit: number;
    windowMs: number;
    remainingBefore: number;
}

const SCOPES: readonly RateLimitScope[] = ['tool', 'project', 'agent'];

export class ToolRateLimiter {
    private readonly rules: readonly RateLimitRule[];
    private readonly limiter: SlidingWindowRateLimiter;

    constructor(rules: readonly RateLimitRule[] = [], options: { clock?: Clock } = {}) {
        this.rules = rules.map((rule, index) => normalizeRule(rule, index));
        this.limiter = new SlidingWindowRateLimiter({ clock: options.clock });
    }

    evaluate(request: RateLimitRequest): RateLimitDecision {
        const cost = request.cost ?? 1;
        assertPositiveInteger(cost, 'cost');
        assertNonEmpty(request.tool, 'tool');
        assertNonEmpty(request.projectId, 'projectId');
        assertNonEmpty(request.agentId, 'agentId');

        const buckets = this.prepare(request);
        if (buckets.length === 0) return { allowed: true, retryAfterMs: 0, remaining: null };

        for (const bucket of buckets) {
            if (bucket.remainingBefore >= cost) continue;

            // acquire() does not consume on denial; it gives the exact retry-after.
            const denied = this.limiter.acquire(bucket.key, bucket.limit, bucket.windowMs, cost);
            return {
                allowed: false,
                retryAfterMs: denied.retryAfterMs,
                remaining: bucket.remainingBefore,
                bucket: {
                    scope: bucket.scope,
                    id: bucket.id,
                    limit: bucket.limit,
                    remaining: bucket.remainingBefore,
                    retryAfterMs: denied.retryAfterMs,
                },
            };
        }

        let remaining = Number.POSITIVE_INFINITY;
        for (const bucket of buckets) {
            const decision = this.limiter.acquire(bucket.key, bucket.limit, bucket.windowMs, cost);
            remaining = Math.min(remaining, decision.remaining);
        }

        return { allowed: true, retryAfterMs: 0, remaining };
    }

    reset(): void {
        this.limiter.reset();
    }

    private prepare(request: RateLimitRequest): PreparedBucket[] {
        const buckets: PreparedBucket[] = [];
        this.rules.forEach((rule, index) => {
            const value = valueFor(rule.scope, request);
            if (rule.id !== undefined && rule.id !== value) return;
            const key = `${rule.scope}:${rule.id ?? '*'}:${value}:${index}`;
            const peeked = this.limiter.peek(key, rule.limit, rule.windowMs);
            buckets.push({
                key,
                scope: rule.scope,
                id: value,
                limit: rule.limit,
                windowMs: rule.windowMs,
                remainingBefore: peeked.remaining,
            });
        });
        return buckets;
    }
}

function valueFor(scope: RateLimitScope, request: RateLimitRequest): string {
    if (scope === 'tool') return request.tool;
    if (scope === 'project') return request.projectId;
    return request.agentId;
}

function normalizeRule(rule: RateLimitRule, index: number): RateLimitRule {
    if (!SCOPES.includes(rule.scope)) throw new Error(`rate limit rule ${index} has an invalid scope: ${String(rule.scope)}`);
    if (rule.id !== undefined) assertNonEmpty(rule.id, `rate limit rule ${index} id`);
    assertPositiveInteger(rule.limit, `rate limit rule ${index} limit`);
    assertPositiveInteger(rule.windowMs, `rate limit rule ${index} windowMs`);
    return Object.freeze({ ...rule });
}

function assertPositiveInteger(value: number, name: string): void {
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer`);
    }
}

function assertNonEmpty(value: string, name: string): void {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`${name} must be a non-empty string`);
}
