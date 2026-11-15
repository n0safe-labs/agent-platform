/**
 * Signed, opaque capability tokens: a job hands a tool an expiring token that
 * names the job/project/tool it may act for, plus optional limits. The secret
 * and clock are injectable so tests and the host can share one implementation.
 *
 * Format: `v1.<base64url(payload)>.<base64url(hmac-sha256)>`
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export type Clock = () => number;

export type CapabilityDenialReason = 'malformed' | 'bad-signature' | 'expired' | 'tool-mismatch' | 'job-mismatch' | 'project-mismatch';

export interface CapabilityLimits {
    /** Maximum tool calls this token may authorize. */
    calls?: number;
    /** Maximum bytes this token may move/read, where applicable. */
    bytes?: number;
    /** Optional lifetime in ms, already reflected in expiresAt. */
    durationMs?: number;
}

export interface CapabilityClaims {
    jobId: string;
    projectId: string;
    tool: string;
    /** Epoch milliseconds. */
    expiresAt: number;
    limits?: CapabilityLimits;
    jti?: string;
}

export interface CapabilityExpectation {
    tool?: string;
    jobId?: string;
    projectId?: string;
}

export type CapabilityVerification =
    | { ok: true; claims: CapabilityClaims }
    | { ok: false; reason: CapabilityDenialReason };

const PREFIX = 'v1';
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const MAX_TOKEN_CHARS = 4_096;

export function issueCapabilityToken(secret: string, claims: CapabilityClaims, clock: Clock = Date.now): string {
    assertSecret(secret);
    validateClaims(claims, clock());
    const payload = base64url(JSON.stringify(claims));
    return `${PREFIX}.${payload}.${sign(secret, `${PREFIX}.${payload}`)}`;
}

export function verifyCapabilityToken(
    secret: string,
    token: string,
    options: { clock?: Clock; expect?: CapabilityExpectation } = {},
): CapabilityVerification {
    assertSecret(secret);
    const clock = options.clock ?? Date.now;
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_CHARS) {
        return { ok: false, reason: 'malformed' };
    }

    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, reason: 'malformed' };
    const [, payloadPart, signaturePart] = parts;
    if (!BASE64URL.test(payloadPart) || !BASE64URL.test(signaturePart)) return { ok: false, reason: 'malformed' };

    const expected = sign(secret, `${PREFIX}.${payloadPart}`);
    if (!constantTimeEquals(expected, signaturePart)) return { ok: false, reason: 'bad-signature' };

    let claims: CapabilityClaims;
    try {
        claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as CapabilityClaims;
    } catch {
        return { ok: false, reason: 'malformed' };
    }
    if (!isClaims(claims)) return { ok: false, reason: 'malformed' };

    if (clock() >= claims.expiresAt) return { ok: false, reason: 'expired' };

    const expect = options.expect ?? {};
    if (expect.tool !== undefined && expect.tool !== claims.tool) return { ok: false, reason: 'tool-mismatch' };
    if (expect.jobId !== undefined && expect.jobId !== claims.jobId) return { ok: false, reason: 'job-mismatch' };
    if (expect.projectId !== undefined && expect.projectId !== claims.projectId) return { ok: false, reason: 'project-mismatch' };

    return { ok: true, claims };
}

function sign(secret: string, value: string): string {
    return base64url(createHmac('sha256', secret).update(value).digest());
}

function constantTimeEquals(a: string, b: string): boolean {
    const left = Buffer.from(a, 'utf8');
    const right = Buffer.from(b, 'utf8');
    return left.length === right.length && timingSafeEqual(left, right);
}

function base64url(value: string | Buffer): string {
    return Buffer.from(value).toString('base64url');
}

function assertSecret(secret: string): void {
    if (typeof secret !== 'string' || secret.length < 16) {
        throw new Error('capability token secret must be at least 16 characters');
    }
}

function validateClaims(claims: CapabilityClaims, now: number): void {
    for (const field of ['jobId', 'projectId', 'tool'] as const) {
        if (typeof claims[field] !== 'string' || claims[field].trim().length === 0) {
            throw new Error(`capability claim ${field} must be a non-empty string`);
        }
    }
    if (!Number.isFinite(claims.expiresAt) || claims.expiresAt <= now) {
        throw new Error('capability claim expiresAt must be a future timestamp');
    }
    if (claims.limits) {
        for (const field of ['calls', 'bytes', 'durationMs'] as const) {
            const value = claims.limits[field];
            if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
                throw new Error(`capability limit ${field} must be a non-negative number`);
            }
        }
    }
    if (claims.jti !== undefined && typeof claims.jti !== 'string') {
        throw new Error('capability claim jti must be a string');
    }
}

function isClaims(value: unknown): value is CapabilityClaims {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.jobId !== 'string' || candidate.jobId.length === 0) return false;
    if (typeof candidate.projectId !== 'string' || candidate.projectId.length === 0) return false;
    if (typeof candidate.tool !== 'string' || candidate.tool.length === 0) return false;
    if (typeof candidate.expiresAt !== 'number' || !Number.isFinite(candidate.expiresAt)) return false;
    if (candidate.jti !== undefined && typeof candidate.jti !== 'string') return false;
    if (candidate.limits !== undefined) {
        if (typeof candidate.limits !== 'object' || candidate.limits === null) return false;
        for (const field of ['calls', 'bytes', 'durationMs'] as const) {
            const limit = (candidate.limits as Record<string, unknown>)[field];
            if (limit !== undefined && (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0)) return false;
        }
    }
    return true;
}
