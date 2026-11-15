/**
 * Inbox dedupe for inbound events (webhooks) and outbound SSE frames. Keys are
 * accepted once per scope within a TTL and the store is capacity bounded, so a
 * replay storms the same event without being processed twice.
 */

import type { Clock } from '../safety/capability-token';
import { stableHash } from './hash';

export type EventScope = 'webhook' | 'sse';

export interface EventDedupeOptions {
    clock?: Clock;
    ttlMs?: number;
    capacity?: number;
}

export type DedupeOutcome =
    | { status: 'accepted'; key: string; expiresAt: number }
    | { status: 'duplicate'; key: string; seenAt: number; expiresAt: number };

interface SeenEvent {
    key: string;
    seenAt: number;
    expiresAt: number;
}

export class EventDedupe {
    private readonly clock: Clock;
    private readonly ttlMs: number;
    private readonly capacity: number;
    private readonly seen = new Map<string, SeenEvent>();

    constructor(options: EventDedupeOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.ttlMs = positive(options.ttlMs ?? 5 * 60_000, 'ttlMs');
        this.capacity = positive(options.capacity ?? 10_000, 'capacity');
    }

    accept(scope: EventScope, key: string): DedupeOutcome {
        if (!key) throw new Error('event key must be a non-empty string');
        const scopedKey = `${scope}:${key}`;
        this.prune();

        const existing = this.seen.get(scopedKey);
        if (existing) {
            return { status: 'duplicate', key, seenAt: existing.seenAt, expiresAt: existing.expiresAt };
        }

        while (this.seen.size >= this.capacity) {
            const oldest = this.seen.keys().next();
            if (oldest.done) break;
            this.seen.delete(oldest.value);
        }

        const now = this.clock();
        const expiresAt = now + this.ttlMs;
        this.seen.set(scopedKey, { key: scopedKey, seenAt: now, expiresAt });
        return { status: 'accepted', key, expiresAt };
    }

    has(scope: EventScope, key: string): boolean {
        this.prune();
        return this.seen.has(`${scope}:${key}`);
    }

    /** Drop expired entries; returns how many were removed. */
    prune(): number {
        const now = this.clock();
        let removed = 0;
        for (const [scopedKey, event] of this.seen) {
            if (event.expiresAt <= now) {
                this.seen.delete(scopedKey);
                removed += 1;
            }
        }
        return removed;
    }

    size(): number {
        return this.seen.size;
    }

    reset(): void {
        this.seen.clear();
    }
}

/** Prefer the provider delivery id; fall back to a stable payload hash. */
export function webhookKey(event: { id?: string; name?: string; payload?: unknown }): string {
    if (event.id) return `delivery:${event.id}`;
    return `${event.name ?? 'event'}:${stableHash(event.payload)}`;
}

export function sseKey(runId: string, sequence: number | string): string {
    if (!runId) throw new Error('runId must be a non-empty string');
    return `${runId}:${sequence}`;
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
    return value;
}
