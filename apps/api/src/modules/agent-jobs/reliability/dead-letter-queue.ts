/**
 * Bounded dead-letter queue. Entries are parked when delivery gives up, can be
 * inspected, replayed once, or discarded. At capacity the oldest parked entry
 * is evicted so the queue never grows without bound.
 */

import type { Clock } from '../safety/capability-token';

export type DeadLetterStatus = 'parked' | 'replayed';

export interface DeadLetterInput<T = unknown> {
    topic: string;
    payload: T;
    reason: string;
    error?: string;
    dedupeKey?: string;
    attempts?: number;
    firstFailedAt?: number;
}

export interface DeadLetterEntry<T = unknown> {
    id: string;
    topic: string;
    payload: T;
    reason: string;
    error?: string;
    dedupeKey?: string;
    attempts: number;
    firstFailedAt: number;
    deadLetteredAt: number;
    status: DeadLetterStatus;
    replayedAt?: number;
}

export type EnqueueResult<T> =
    | { status: 'accepted'; entry: DeadLetterEntry<T>; evicted?: DeadLetterEntry<T> }
    | { status: 'duplicate'; entry: DeadLetterEntry<T> };

export type ReplayResult<T> =
    | { status: 'replayed'; entry: DeadLetterEntry<T> }
    | { status: 'already-replayed'; entry: DeadLetterEntry<T> }
    | { status: 'missing' };

export interface DeadLetterQueueOptions {
    clock?: Clock;
    capacity?: number;
    idPrefix?: string;
}

export class DeadLetterQueue<T = unknown> {
    readonly capacity: number;
    private readonly clock: Clock;
    private readonly idPrefix: string;
    private readonly entriesById = new Map<string, DeadLetterEntry<T>>();
    private readonly dedupe = new Map<string, string>();
    private sequence = 0;

    constructor(options: DeadLetterQueueOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.capacity = Math.max(1, Math.floor(options.capacity ?? 1_000));
        this.idPrefix = options.idPrefix ?? 'dlq';
    }

    enqueue(input: DeadLetterInput<T>): EnqueueResult<T> {
        if (!input.topic) throw new Error('dead letter topic must be a non-empty string');
        const dedupeKey = input.dedupeKey ? `${input.topic}:${input.dedupeKey}` : undefined;
        if (dedupeKey) {
            const existingId = this.dedupe.get(dedupeKey);
            if (existingId) {
                return { status: 'duplicate', entry: this.entriesById.get(existingId) as DeadLetterEntry<T> };
            }
        }

        let evicted: DeadLetterEntry<T> | undefined;
        if (this.entriesById.size >= this.capacity) evicted = this.evictOldest();

        const now = this.clock();
        const entry: DeadLetterEntry<T> = {
            id: `${this.idPrefix}-${++this.sequence}`,
            topic: input.topic,
            payload: input.payload,
            reason: input.reason,
            error: input.error,
            dedupeKey: input.dedupeKey,
            attempts: Math.max(0, input.attempts ?? 0),
            firstFailedAt: input.firstFailedAt ?? now,
            deadLetteredAt: now,
            status: 'parked',
        };
        this.entriesById.set(entry.id, entry);
        if (dedupeKey) this.dedupe.set(dedupeKey, entry.id);
        return evicted ? { status: 'accepted', entry, evicted } : { status: 'accepted', entry };
    }

    /** Mark an entry replayed exactly once and hand its payload back. */
    replay(id: string): ReplayResult<T> {
        const entry = this.entriesById.get(id);
        if (!entry) return { status: 'missing' };
        if (entry.status === 'replayed') return { status: 'already-replayed', entry };
        entry.status = 'replayed';
        entry.replayedAt = this.clock();
        return { status: 'replayed', entry };
    }

    replayAll(topic?: string): DeadLetterEntry<T>[] {
        const replayed: DeadLetterEntry<T>[] = [];
        for (const entry of this.entriesById.values()) {
            if (entry.status !== 'parked') continue;
            if (topic !== undefined && entry.topic !== topic) continue;
            this.replay(entry.id);
            replayed.push(entry);
        }
        return replayed;
    }

    inspect(id: string): DeadLetterEntry<T> | undefined {
        return this.entriesById.get(id);
    }

    list(topic?: string): DeadLetterEntry<T>[] {
        const all = [...this.entriesById.values()];
        return topic === undefined ? all : all.filter((entry) => entry.topic === topic);
    }

    discard(id: string): boolean {
        const entry = this.entriesById.get(id);
        if (!entry) return false;
        this.entriesById.delete(id);
        if (entry.dedupeKey) this.dedupe.delete(`${entry.topic}:${entry.dedupeKey}`);
        return true;
    }

    size(): number {
        return this.entriesById.size;
    }

    parkedCount(): number {
        let count = 0;
        for (const entry of this.entriesById.values()) if (entry.status === 'parked') count += 1;
        return count;
    }

    isFull(): boolean {
        return this.entriesById.size >= this.capacity;
    }

    private evictOldest(): DeadLetterEntry<T> | undefined {
        let oldest: DeadLetterEntry<T> | undefined;
        for (const entry of this.entriesById.values()) {
            if (entry.status !== 'parked') continue;
            if (!oldest || entry.deadLetteredAt < oldest.deadLetteredAt) oldest = entry;
        }
        if (!oldest) {
            const first = this.entriesById.values().next();
            oldest = first.done ? undefined : first.value;
        }
        if (oldest) this.discard(oldest.id);
        return oldest;
    }
}
