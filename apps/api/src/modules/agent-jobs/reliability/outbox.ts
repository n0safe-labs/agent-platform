/**
 * Durable in-memory outbox for exactly-once-ish delivery. Publish dedupes by
 * topic+key, claim leases a message under a visibility timeout, ack settles it,
 * and failed or expired deliveries retry until the attempt cap dead-letters
 * them. Clock is injectable; no timers run in the background.
 */

import type { Clock } from '../safety/capability-token';

export type OutboxState = 'pending' | 'inflight' | 'acked' | 'dead';

export interface OutboxMessage<T = unknown> {
    id: string;
    topic: string;
    dedupeKey: string;
    payload: T;
    state: OutboxState;
    attempts: number;
    maxAttempts: number;
    enqueuedAt: number;
    visibleAt: number;
    leaseUntil?: number;
    ackedAt?: number;
    lastError?: string;
}

export interface PublishInput<T> {
    topic: string;
    dedupeKey: string;
    payload: T;
    maxAttempts?: number;
    delayMs?: number;
}

export type PublishResult<T> =
    | { status: 'enqueued'; message: OutboxMessage<T> }
    | { status: 'duplicate'; message: OutboxMessage<T> }
    | { status: 'rejected'; reason: 'queue-full' };

export interface OutboxOptions {
    clock?: Clock;
    visibilityTimeoutMs?: number;
    maxAttempts?: number;
    maxDepth?: number;
    idPrefix?: string;
}

export interface OutboxDepth {
    pending: number;
    inflight: number;
    acked: number;
    dead: number;
    total: number;
}

export class ReliableOutbox<T = unknown> {
    private readonly clock: Clock;
    private readonly visibilityTimeoutMs: number;
    private readonly maxAttempts: number;
    private readonly maxDepth: number;
    private readonly idPrefix: string;
    private readonly messages = new Map<string, OutboxMessage<T>>();
    private readonly dedupe = new Map<string, string>();
    private sequence = 0;

    constructor(options: OutboxOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.visibilityTimeoutMs = positive(options.visibilityTimeoutMs ?? 30_000, 'visibilityTimeoutMs');
        this.maxAttempts = positive(options.maxAttempts ?? 5, 'maxAttempts');
        this.maxDepth = positive(options.maxDepth ?? 10_000, 'maxDepth');
        this.idPrefix = options.idPrefix ?? 'msg';
    }

    publish(input: PublishInput<T>): PublishResult<T> {
        if (!input.topic) throw new Error('outbox topic must be a non-empty string');
        assertKey(input.dedupeKey);
        const dedupeKey = `${input.topic}:${input.dedupeKey}`;
        const existingId = this.dedupe.get(dedupeKey);
        if (existingId) {
            return { status: 'duplicate', message: this.messages.get(existingId) as OutboxMessage<T> };
        }

        const depth = this.depth();
        if (depth.pending + depth.inflight >= this.maxDepth) {
            return { status: 'rejected', reason: 'queue-full' };
        }

        const now = this.clock();
        const message: OutboxMessage<T> = {
            id: `${this.idPrefix}-${++this.sequence}`,
            topic: input.topic,
            dedupeKey: input.dedupeKey,
            payload: input.payload,
            state: 'pending',
            attempts: 0,
            maxAttempts: positive(input.maxAttempts ?? this.maxAttempts, 'maxAttempts'),
            enqueuedAt: now,
            visibleAt: now + Math.max(0, input.delayMs ?? 0),
        };
        this.messages.set(message.id, message);
        this.dedupe.set(dedupeKey, message.id);
        return { status: 'enqueued', message };
    }

    /** Reclaim expired leases, then lease the oldest visible message. */
    claim(topic?: string): OutboxMessage<T> | undefined {
        this.reclaimExpired();
        const now = this.clock();
        for (const message of this.messages.values()) {
            if (topic !== undefined && message.topic !== topic) continue;
            if (message.state !== 'pending' || message.visibleAt > now) continue;
            if (message.attempts >= message.maxAttempts) {
                this.markDead(message);
                continue;
            }
            message.state = 'inflight';
            message.attempts += 1;
            message.leaseUntil = now + this.visibilityTimeoutMs;
            return message;
        }
        return undefined;
    }

    /** Idempotent settle. Returns false for unknown or already-acked ids. */
    ack(id: string): boolean {
        const message = this.messages.get(id);
        if (!message) return false;
        if (message.state === 'acked') return true;
        if (message.state !== 'inflight' && message.state !== 'pending') return false;
        message.state = 'acked';
        message.ackedAt = this.clock();
        message.leaseUntil = undefined;
        return true;
    }

    /** Schedule a retry, or dead-letter once the attempt cap is reached. */
    fail(id: string, options: { error?: string; retryAfterMs?: number } = {}): OutboxMessage<T> | undefined {
        const message = this.messages.get(id);
        if (!message) return undefined;
        if (message.state === 'acked' || message.state === 'dead') return message;
        message.lastError = options.error;
        if (message.attempts >= message.maxAttempts) {
            this.markDead(message);
            return message;
        }
        message.state = 'pending';
        message.leaseUntil = undefined;
        message.visibleAt = this.clock() + Math.max(0, options.retryAfterMs ?? 0);
        return message;
    }

    /** Return expired in-flight messages to pending; counts reclaimed leases. */
    reclaimExpired(): number {
        const now = this.clock();
        let reclaimed = 0;
        for (const message of this.messages.values()) {
            if (message.state !== 'inflight' || message.leaseUntil === undefined || message.leaseUntil > now) continue;
            reclaimed += 1;
            if (message.attempts >= message.maxAttempts) {
                this.markDead(message);
            } else {
                message.state = 'pending';
                message.leaseUntil = undefined;
                message.visibleAt = now;
            }
        }
        return reclaimed;
    }

    get(id: string): OutboxMessage<T> | undefined {
        return this.messages.get(id);
    }

    findByDedupe(topic: string, dedupeKey: string): OutboxMessage<T> | undefined {
        const id = this.dedupe.get(`${topic}:${dedupeKey}`);
        return id ? this.messages.get(id) : undefined;
    }

    entries(topic?: string): OutboxMessage<T>[] {
        const all = [...this.messages.values()];
        return topic === undefined ? all : all.filter((message) => message.topic === topic);
    }

    depth(): OutboxDepth {
        const depth: OutboxDepth = { pending: 0, inflight: 0, acked: 0, dead: 0, total: 0 };
        for (const message of this.messages.values()) {
            depth[message.state] += 1;
            depth.total += 1;
        }
        return depth;
    }

    /** Remove and return dead messages so a dead-letter queue can adopt them. */
    drainDead(): OutboxMessage<T>[] {
        const dead = [...this.messages.values()].filter((message) => message.state === 'dead');
        for (const message of dead) this.messages.delete(message.id);
        return dead;
    }

    /** Drop acked messages older than the retention window. */
    pruneAcked(olderThanMs: number): number {
        const cutoff = this.clock() - Math.max(0, olderThanMs);
        let removed = 0;
        for (const message of this.messages.values()) {
            if (message.state === 'acked' && (message.ackedAt ?? message.enqueuedAt) <= cutoff) {
                this.messages.delete(message.id);
                removed += 1;
            }
        }
        return removed;
    }

    private markDead(message: OutboxMessage<T>): void {
        message.state = 'dead';
        message.leaseUntil = undefined;
        this.dedupe.delete(`${message.topic}:${message.dedupeKey}`);
    }
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}

function assertKey(key: string): void {
    if (typeof key !== 'string' || key.length === 0) throw new Error('outbox dedupeKey must be a non-empty string');
}
