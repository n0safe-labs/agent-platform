/**
 * Just-in-time secret grants.
 *
 * A grant is requested for one project (and optionally one job), has an expiry, and carries its own value in memory.
 * `oneRun` grants are revoked the first time they are consumed; every grant is revoked when it expires or is swept.
 * The ledger never returns a value through `list()` or JSON serialization, and every use goes through the audit hook.
 */

import type { Clock } from '@/modules/agent-jobs/safety/capability-token';

export interface SecretGrantRequest {
    name: string;
    projectId: string;
    /** Restrict the grant to one job. Null/undefined means any job in the project. */
    jobId?: string | null;
    /** How long the grant stays usable. */
    ttlMs: number;
    /** Consume once and revoke immediately. */
    oneRun?: boolean;
    /** The secret value, read from the environment by the caller; never shown by the ledger. */
    value: string;
    requestedBy?: string;
}

export interface SecretGrantView {
    id: string;
    name: string;
    projectId: string;
    jobId: string | null;
    oneRun: boolean;
    createdAt: number;
    expiresAt: number;
    usedAt: number | null;
    revokedAt: number | null;
    revokedBy: string | null;
    requestedBy: string;
}

export type SecretGrantEventType = 'granted' | 'used' | 'revoked' | 'expired';

export interface SecretGrantEvent {
    type: SecretGrantEventType;
    grant: SecretGrantView;
    at: number;
    reason?: string;
}

export type SecretGrantUse = { ok: true; value: string } | { ok: false; reason: 'not-found' | 'expired' | 'used' | 'forbidden' };

export interface JitSecretLedgerOptions {
    clock?: Clock;
    /** Deterministic id source for tests. */
    random?: () => number;
    /** Audit sink; called for every grant lifecycle event. Must never throw. */
    onEvent?: (event: SecretGrantEvent) => void;
}

interface StoredGrant extends SecretGrantView {
    value: string;
}

const MIN_SECRET_LENGTH = 4;
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const DEFAULT_TTL_MS = 15 * 60_000;
const MAX_TTL_MS = 24 * 3600_000;

const view = (grant: StoredGrant): SecretGrantView => ({
    id: grant.id,
    name: grant.name,
    projectId: grant.projectId,
    jobId: grant.jobId,
    oneRun: grant.oneRun,
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAt,
    usedAt: grant.usedAt,
    revokedAt: grant.revokedAt,
    revokedBy: grant.revokedBy,
    requestedBy: grant.requestedBy,
});

export class JitSecretLedger {
    private readonly grants = new Map<string, StoredGrant>();
    private readonly now: Clock;
    private readonly random: () => number;
    private readonly onEvent?: (event: SecretGrantEvent) => void;
    private sequence = 0;

    constructor(options: JitSecretLedgerOptions = {}) {
        this.now = options.clock ?? Date.now;
        this.random = options.random ?? Math.random;
        this.onEvent = options.onEvent;
    }

    request(input: SecretGrantRequest): SecretGrantView {
        if (!NAME.test(input.name)) throw new TypeError('secret name must look like an environment variable');
        if (!input.projectId.trim()) throw new TypeError('secret projectId must be a non-empty string');
        if (typeof input.value !== 'string' || input.value.length < MIN_SECRET_LENGTH) {
            throw new TypeError(`secret value must be at least ${MIN_SECRET_LENGTH} characters`);
        }
        const ttl = input.ttlMs ?? DEFAULT_TTL_MS;
        if (!Number.isFinite(ttl) || ttl <= 0 || ttl > MAX_TTL_MS) throw new RangeError('secret TTL must be between 1ms and 24h');
        const at = this.now();
        this.sweep(at);
        const grant: StoredGrant = {
            id: `sg_${(this.sequence += 1).toString(36)}_${Math.floor(this.random() * 36 ** 6).toString(36)}`,
            name: input.name,
            projectId: input.projectId,
            jobId: input.jobId ?? null,
            oneRun: input.oneRun === true,
            createdAt: at,
            expiresAt: at + ttl,
            usedAt: null,
            revokedAt: null,
            revokedBy: null,
            requestedBy: input.requestedBy ?? 'rule',
            value: input.value,
        };
        this.grants.set(grant.id, grant);
        this.emit('granted', grant);
        return view(grant);
    }

    /** Resolve a grant for this project/job. A one-run grant is marked used and revoked right away. */
    consume(name: string, projectId: string, jobId?: string | null): SecretGrantUse {
        const at = this.now();
        this.sweep(at);
        const candidates = [...this.grants.values()].filter(
            (grant) => grant.name === name && grant.projectId === projectId && (grant.jobId === null || grant.jobId === (jobId ?? null)),
        );
        if (!candidates.length) return { ok: false, reason: 'not-found' };
        const usable = candidates.filter((grant) => grant.revokedAt === null && grant.expiresAt > at);
        if (!usable.length) {
            const consumed = candidates.some((grant) => grant.usedAt !== null);
            return { ok: false, reason: consumed ? 'used' : 'expired' };
        }
        // The most specific grant wins, then the newest one.
        const grant = usable.sort((left, right) => (right.jobId ? 1 : 0) - (left.jobId ? 1 : 0) || right.createdAt - left.createdAt)[0];
        grant.usedAt = at;
        this.emit('used', grant);
        if (grant.oneRun) {
            grant.revokedAt = at;
            grant.revokedBy = 'one-run';
            this.emit('revoked', grant, 'consumed by its one-run grant');
        }
        return { ok: true, value: grant.value };
    }

    revoke(id: string, by = 'operator'): boolean {
        const grant = this.grants.get(id);
        if (!grant || grant.revokedAt !== null) return false;
        grant.revokedAt = this.now();
        grant.revokedBy = by;
        this.emit('revoked', grant);
        return true;
    }

    /** Auto-revoke every grant whose expiry has passed. Returns the grants revoked now. */
    sweep(at: number = this.now()): SecretGrantView[] {
        const expired: SecretGrantView[] = [];
        for (const grant of this.grants.values()) {
            if (grant.revokedAt !== null || grant.expiresAt > at) continue;
            grant.revokedAt = at;
            grant.revokedBy = 'expiry';
            expired.push(view(grant));
            this.emit('expired', grant);
        }
        return expired;
    }

    /** Active and historical grants, without values. */
    list(filter: { projectId?: string; jobId?: string; name?: string } = {}): SecretGrantView[] {
        this.sweep();
        return [...this.grants.values()]
            .filter((grant) => filter.projectId === undefined || grant.projectId === filter.projectId)
            .filter((grant) => filter.jobId === undefined || grant.jobId === filter.jobId)
            .filter((grant) => filter.name === undefined || grant.name === filter.name)
            .sort((left, right) => right.createdAt - left.createdAt)
            .map(view);
    }

    /** Prevent accidental value leakage when a ledger is serialized. */
    toJSON(): SecretGrantView[] {
        return this.list();
    }

    private emit(type: SecretGrantEventType, grant: StoredGrant, reason?: string): void {
        try {
            this.onEvent?.({ type, grant: view(grant), at: this.now(), ...(reason === undefined ? {} : { reason }) });
        } catch {
            // Audit is best effort: a failing sink must not change the decision.
        }
    }
}
