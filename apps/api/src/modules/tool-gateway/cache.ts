/**
 * Bounded tool result cache. Keys are `sha256(tool + stable(args) + scope)`;
 * entries expire by TTL and by a maximum entry count (LRU insertion order).
 * Invalidation hooks let callers observe evictions, expirations and manual
 * invalidations.
 */

import { createHash } from 'node:crypto';
import type { Clock } from '@/modules/agent-jobs/safety/capability-token';

export interface CacheKeyInput {
    tool: string;
    args: unknown;
    /** Isolation scope, e.g. `project:agent`. */
    scope: string;
}

export type CacheInvalidationReason = 'expired' | 'evicted' | 'invalidated' | 'cleared';

export interface CacheInvalidation {
    key: string;
    tool: string;
    scope: string;
    reason: CacheInvalidationReason;
    at: number;
}

export type CacheLookup<T> =
    | { hit: true; value: T; ageMs: number }
    | { hit: false };

export interface ToolResultCacheOptions {
    clock?: Clock;
    /** Defaults to 30 seconds. */
    ttlMs?: number;
    /** Defaults to 100 entries. */
    maxEntries?: number;
}

interface CacheEntry<T> {
    key: string;
    tool: string;
    scope: string;
    value: T;
    storedAt: number;
}

export class ToolResultCache<T = unknown> {
    private readonly clock: Clock;
    private readonly ttlMs: number;
    private readonly maxEntries: number;
    private readonly entries = new Map<string, CacheEntry<T>>();
    private readonly hooks = new Set<(event: CacheInvalidation) => void>();

    constructor(options: ToolResultCacheOptions = {}) {
        this.clock = options.clock ?? Date.now;
        this.ttlMs = positiveInteger(options.ttlMs ?? 30_000, 'ttlMs');
        this.maxEntries = positiveInteger(options.maxEntries ?? 100, 'maxEntries');
    }

    key(input: CacheKeyInput): string {
        assertKeyInput(input);
        return createHash('sha256')
            .update(`${input.tool}\n${input.scope}\n${stableSerialize(input.args)}`)
            .digest('hex');
    }

    get(input: CacheKeyInput): CacheLookup<T> {
        const key = this.key(input);
        const entry = this.entries.get(key);
        if (!entry) return { hit: false };

        const now = this.clock();
        const ageMs = now - entry.storedAt;
        if (ageMs >= this.ttlMs) {
            this.entries.delete(key);
            this.notify({ key, tool: entry.tool, scope: entry.scope, reason: 'expired', at: now });
            return { hit: false };
        }

        // Refresh LRU order without extending the TTL.
        this.entries.delete(key);
        this.entries.set(key, entry);
        return { hit: true, value: entry.value, ageMs };
    }

    set(input: CacheKeyInput, value: T): string {
        const key = this.key(input);
        const now = this.clock();

        this.entries.delete(key);
        this.evictExpired(now);
        while (this.entries.size >= this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            if (oldest === undefined) break;
            const entry = this.entries.get(oldest);
            this.entries.delete(oldest);
            if (entry) this.notify({ key: oldest, tool: entry.tool, scope: entry.scope, reason: 'evicted', at: now });
        }

        this.entries.set(key, {
            key,
            tool: input.tool,
            scope: input.scope,
            value,
            storedAt: now,
        });
        return key;
    }

    invalidate(input: CacheKeyInput): boolean {
        const key = this.key(input);
        const entry = this.entries.get(key);
        if (!entry) return false;
        this.entries.delete(key);
        this.notify({ key, tool: entry.tool, scope: entry.scope, reason: 'invalidated', at: this.clock() });
        return true;
    }

    invalidateTool(tool: string): number {
        return this.invalidateWhere((entry) => entry.tool === tool);
    }

    invalidateScope(scope: string): number {
        return this.invalidateWhere((entry) => entry.scope === scope);
    }

    clear(): void {
        const at = this.clock();
        const entries = [...this.entries.values()];
        this.entries.clear();
        for (const entry of entries) {
            this.notify({ key: entry.key, tool: entry.tool, scope: entry.scope, reason: 'cleared', at });
        }
    }

    onInvalidate(hook: (event: CacheInvalidation) => void): () => void {
        this.hooks.add(hook);
        return () => this.hooks.delete(hook);
    }

    size(): number {
        return this.entries.size;
    }

    private invalidateWhere(predicate: (entry: CacheEntry<T>) => boolean): number {
        const matches = [...this.entries.values()].filter(predicate);
        const at = this.clock();
        for (const entry of matches) {
            this.entries.delete(entry.key);
            this.notify({ key: entry.key, tool: entry.tool, scope: entry.scope, reason: 'invalidated', at });
        }
        return matches.length;
    }

    private evictExpired(now: number): void {
        for (const [key, entry] of this.entries) {
            if (now - entry.storedAt < this.ttlMs) continue;
            this.entries.delete(key);
            this.notify({ key, tool: entry.tool, scope: entry.scope, reason: 'expired', at: now });
        }
    }

    private notify(event: CacheInvalidation): void {
        for (const hook of this.hooks) {
            try {
                hook(event);
            } catch {
                // Hooks are observers; a broken hook must not corrupt the cache.
            }
        }
    }
}

/** Deterministic, bounded serialization used only for hashing. */
function stableSerialize(value: unknown, depth = 0, seen = new WeakSet<object>()): string {
    if (value === null) return 'null';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'bigint') return JSON.stringify(`${value}n`);
    if (typeof value === 'undefined') return 'undefined';
    if (typeof value === 'function' || typeof value === 'symbol') return JSON.stringify(`<${typeof value}>`);
    if (depth >= 8) return '"<deep>"';
    if (seen.has(value)) return '"<circular>"';

    seen.add(value);
    let output: string;
    if (Array.isArray(value)) {
        output = `[${value.slice(0, 100).map((item) => stableSerialize(item, depth + 1, seen)).join(',')}]`;
    } else {
        const keys = Object.keys(value as Record<string, unknown>).sort().slice(0, 100);
        const entries = keys.map((key) => `${JSON.stringify(key)}:${stableSerialize((value as Record<string, unknown>)[key], depth + 1, seen)}`);
        output = `{${entries.join(',')}}`;
    }
    seen.delete(value);
    return output;
}

function assertKeyInput(input: CacheKeyInput): void {
    if (typeof input !== 'object' || input === null) throw new Error('cache key input must be an object');
    if (typeof input.tool !== 'string' || input.tool.length === 0) throw new Error('cache tool must be a non-empty string');
    if (typeof input.scope !== 'string' || input.scope.length === 0) throw new Error('cache scope must be a non-empty string');
}

function positiveInteger(value: number, name: string): number {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
}
