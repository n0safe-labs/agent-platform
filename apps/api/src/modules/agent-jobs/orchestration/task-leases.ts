/**
 * In-memory task leases with an injected clock.
 *
 * A lease says one owner is allowed to work on a key (a file, a repository, a task). Acquiring a key that is held by a live
 * lease conflicts; expired leases can be taken over. Release is idempotent: releasing a key nobody holds is not an error.
 */

export interface Lease {
    key: string;
    owner: string;
    acquiredAt: number;
    expiresAt: number;
    renewedAt: number | null;
}

export interface LeaseManagerOptions {
    now: () => number;
    defaultTtlMs?: number;
}

export type AcquireResult =
    | { ok: true; lease: Lease }
    | { ok: false; reason: 'conflict'; holder: string; expiresAt: number };

export type RenewResult =
    | { ok: true; lease: Lease }
    | { ok: false; reason: 'not-found' | 'not-owner'; holder?: string };

export type ReleaseResult = { ok: true; released: boolean } | { ok: false; reason: 'not-owner'; holder: string };

const DEFAULT_TTL_MS = 60_000;

export class LeaseManager {
    private readonly leases = new Map<string, Lease>();
    private readonly now: () => number;
    private readonly defaultTtlMs: number;

    constructor(options: LeaseManagerOptions) {
        if (!options || typeof options.now !== 'function') throw new TypeError('LeaseManager needs a now() clock');
        const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS;
        assertTtl(defaultTtlMs);
        this.now = options.now;
        this.defaultTtlMs = defaultTtlMs;
    }

    acquire(key: string, owner: string, ttlMs = this.defaultTtlMs): AcquireResult {
        assertName(key, 'key');
        assertName(owner, 'owner');
        assertTtl(ttlMs);
        const now = this.clock();
        this.sweepAt(now);
        const existing = this.leases.get(key);
        if (existing) return { ok: false, reason: 'conflict', holder: existing.owner, expiresAt: existing.expiresAt };
        const lease: Lease = { key, owner, acquiredAt: now, expiresAt: now + ttlMs, renewedAt: null };
        this.leases.set(key, lease);
        return { ok: true, lease: { ...lease } };
    }

    renew(key: string, owner: string, ttlMs = this.defaultTtlMs): RenewResult {
        assertName(key, 'key');
        assertName(owner, 'owner');
        assertTtl(ttlMs);
        const now = this.clock();
        this.sweepAt(now);
        const existing = this.leases.get(key);
        if (!existing) return { ok: false, reason: 'not-found' };
        if (existing.owner !== owner) return { ok: false, reason: 'not-owner', holder: existing.owner };
        existing.expiresAt = now + ttlMs;
        existing.renewedAt = now;
        return { ok: true, lease: { ...existing } };
    }

    /** Idempotent: a missing or expired lease counts as already released. */
    release(key: string, owner: string): ReleaseResult {
        assertName(key, 'key');
        assertName(owner, 'owner');
        const now = this.clock();
        this.sweepAt(now);
        const existing = this.leases.get(key);
        if (!existing) return { ok: true, released: false };
        if (existing.owner !== owner) return { ok: false, reason: 'not-owner', holder: existing.owner };
        this.leases.delete(key);
        return { ok: true, released: true };
    }

    get(key: string): Lease | null {
        assertName(key, 'key');
        this.sweepAt(this.clock());
        const lease = this.leases.get(key);
        return lease ? { ...lease } : null;
    }

    isHeld(key: string): boolean {
        return this.get(key) !== null;
    }

    /** Removes expired leases and returns their keys, sorted. */
    sweep(): string[] {
        const now = this.clock();
        const removed: string[] = [];
        for (const [key, lease] of this.leases) {
            if (lease.expiresAt <= now) {
                this.leases.delete(key);
                removed.push(key);
            }
        }
        return removed.sort();
    }

    /** Live leases, sorted by key for deterministic output. */
    list(): Lease[] {
        this.sweepAt(this.clock());
        return [...this.leases.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((lease) => ({ ...lease }));
    }

    private clock(): number {
        const now = this.now();
        if (typeof now !== 'number' || !Number.isFinite(now)) throw new RangeError('clock must return a finite number');
        return now;
    }

    private sweepAt(now: number): void {
        for (const [key, lease] of this.leases) {
            if (lease.expiresAt <= now) this.leases.delete(key);
        }
    }
}

const assertName = (value: string, label: string): void => {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`lease ${label} must be a non-empty string`);
};

const assertTtl = (ttlMs: number): void => {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
        throw new RangeError('lease ttl must be a finite, positive number of milliseconds');
    }
};
