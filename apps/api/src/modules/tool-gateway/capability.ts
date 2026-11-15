/**
 * Capability broker on top of the safety module's signed tokens.
 *
 * Adds issuance from a TTL and an in-memory call budget per token. Verification
 * is stateless; `consume` verifies and charges one call. Token tracking is
 * bounded and prunes expired entries; when the tracking table is full, new
 * tokens fail closed instead of silently resetting a budget.
 */

import { createHash } from 'node:crypto';
import {
    issueCapabilityToken,
    verifyCapabilityToken,
    type CapabilityClaims,
    type CapabilityDenialReason,
    type CapabilityExpectation,
    type CapabilityLimits,
    type Clock,
} from '@/modules/agent-jobs/safety/capability-token';

export interface CapabilityIssueInput {
    jobId: string;
    projectId: string;
    tool: string;
    /** Token lifetime in milliseconds. */
    ttlMs: number;
    limits?: CapabilityLimits;
    jti?: string;
}

export type CapabilityBrokerDenial = CapabilityDenialReason | 'calls-exhausted' | 'token-tracking-full';

export type CapabilityCheck =
    | { ok: true; claims: CapabilityClaims; remainingCalls: number | null }
    | { ok: false; reason: CapabilityBrokerDenial };

export interface CapabilityBrokerOptions {
    clock?: Clock;
    maxTrackedTokens?: number;
}

interface Usage {
    used: number;
    expiresAt: number;
}

export class CapabilityBroker {
    private readonly secret: string;
    private readonly clock: Clock;
    private readonly maxTrackedTokens: number;
    private readonly usage = new Map<string, Usage>();

    constructor(secret: string, options: CapabilityBrokerOptions = {}) {
        if (typeof secret !== 'string' || secret.length < 16) throw new Error('capability secret must be at least 16 characters');
        this.secret = secret;
        this.clock = options.clock ?? Date.now;
        this.maxTrackedTokens = positiveInteger(options.maxTrackedTokens ?? 1_000, 'maxTrackedTokens');
    }

    issue(input: CapabilityIssueInput): string {
        if (!Number.isFinite(input.ttlMs) || input.ttlMs <= 0) throw new Error('capability ttlMs must be positive');
        return issueCapabilityToken(
            this.secret,
            {
                jobId: input.jobId,
                projectId: input.projectId,
                tool: input.tool,
                expiresAt: this.clock() + input.ttlMs,
                limits: input.limits,
                jti: input.jti,
            },
            this.clock,
        );
    }

    verify(token: string, expect: CapabilityExpectation = {}): CapabilityCheck {
        const result = verifyCapabilityToken(this.secret, token, { clock: this.clock, expect });
        if (!result.ok) return result;

        const calls = result.claims.limits?.calls;
        const used = this.usage.get(hashToken(token))?.used ?? 0;
        return {
            ok: true,
            claims: result.claims,
            remainingCalls: calls === undefined ? null : Math.max(0, calls - used),
        };
    }

    /** Verify and charge one call against the token's call budget. */
    consume(token: string, expect: CapabilityExpectation = {}): CapabilityCheck {
        const result = verifyCapabilityToken(this.secret, token, { clock: this.clock, expect });
        if (!result.ok) return result;

        const now = this.clock();
        this.prune(now);

        const key = hashToken(token);
        let usage = this.usage.get(key);
        if (!usage) {
            if (this.usage.size >= this.maxTrackedTokens) return { ok: false, reason: 'token-tracking-full' };
            usage = { used: 0, expiresAt: result.claims.expiresAt };
            this.usage.set(key, usage);
        }

        const calls = result.claims.limits?.calls;
        if (calls !== undefined && usage.used >= calls) return { ok: false, reason: 'calls-exhausted' };

        usage.used += 1;
        return {
            ok: true,
            claims: result.claims,
            remainingCalls: calls === undefined ? null : Math.max(0, calls - usage.used),
        };
    }

    usedCalls(token: string): number {
        return this.usage.get(hashToken(token))?.used ?? 0;
    }

    reset(): void {
        this.usage.clear();
    }

    private prune(now: number): void {
        for (const [key, usage] of this.usage) {
            if (usage.expiresAt <= now) this.usage.delete(key);
        }
    }
}

function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

function positiveInteger(value: number, name: string): number {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
}
