import { describe, expect, it } from 'vitest';
import { issueCapabilityToken, verifyCapabilityToken, type CapabilityClaims } from './capability-token';

const SECRET = 'test-secret-at-least-16-chars';
const NOW = 1_700_000_000_000;
const clock = () => NOW;

const claims = (overrides: Partial<CapabilityClaims> = {}): CapabilityClaims => ({
    jobId: 'job-1',
    projectId: 'proj-1',
    tool: 'fetch_repo',
    expiresAt: NOW + 60_000,
    limits: { calls: 10, bytes: 1_000 },
    ...overrides,
});

describe('capability tokens', () => {
    it('issues a token that verifies with its claims intact', () => {
        const token = issueCapabilityToken(SECRET, claims({ jti: 'abc' }), clock);
        expect(token.startsWith('v1.')).toBe(true);
        const result = verifyCapabilityToken(SECRET, token, { clock, expect: { tool: 'fetch_repo', jobId: 'job-1', projectId: 'proj-1' } });
        expect(result).toEqual({ ok: true, claims: claims({ jti: 'abc' }) });
    });

    it('rejects a tampered payload and a tampered signature', () => {
        const token = issueCapabilityToken(SECRET, claims(), clock);
        const [prefix, payload, signature] = token.split('.');
        const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        decoded.tool = 'delete_repo';
        const swap = Buffer.from(JSON.stringify(decoded)).toString('base64url');
        expect(verifyCapabilityToken(SECRET, `${prefix}.${swap}.${signature}`, { clock })).toEqual({ ok: false, reason: 'bad-signature' });
        expect(verifyCapabilityToken(SECRET, `${prefix}.${payload}.${signature.slice(0, -2)}AA`, { clock })).toEqual({ ok: false, reason: 'bad-signature' });
    });

    it('rejects tokens signed with another secret', () => {
        const token = issueCapabilityToken(SECRET, claims(), clock);
        expect(verifyCapabilityToken('another-secret-16-chars', token, { clock })).toEqual({ ok: false, reason: 'bad-signature' });
    });

    it('rejects an expired token at the exact expiry instant', () => {
        const token = issueCapabilityToken(SECRET, claims({ expiresAt: NOW + 1_000 }), clock);
        expect(verifyCapabilityToken(SECRET, token, { clock: () => NOW + 999 }).ok).toBe(true);
        expect(verifyCapabilityToken(SECRET, token, { clock: () => NOW + 1_000 })).toEqual({ ok: false, reason: 'expired' });
    });

    it('enforces tool, job and project scope', () => {
        const token = issueCapabilityToken(SECRET, claims(), clock);
        expect(verifyCapabilityToken(SECRET, token, { clock, expect: { tool: 'other' } })).toEqual({ ok: false, reason: 'tool-mismatch' });
        expect(verifyCapabilityToken(SECRET, token, { clock, expect: { jobId: 'job-2' } })).toEqual({ ok: false, reason: 'job-mismatch' });
        expect(verifyCapabilityToken(SECRET, token, { clock, expect: { projectId: 'proj-2' } })).toEqual({ ok: false, reason: 'project-mismatch' });
    });

    it('rejects malformed tokens without throwing', () => {
        for (const token of ['', 'v1.only-two', 'v2.a.b', 'v1.@@@.###', 'v1..', 'x'.repeat(5_000)]) {
            expect(verifyCapabilityToken(SECRET, token, { clock }).ok).toBe(false);
        }
        expect(verifyCapabilityToken(SECRET, 'v1.abc.def', { clock })).toMatchObject({ ok: false, reason: expect.stringMatching(/malformed|bad-signature/) });
    });

    it('refuses weak secrets and already-expired claims', () => {
        expect(() => issueCapabilityToken('short', claims(), clock)).toThrow(/at least 16/);
        expect(() => issueCapabilityToken(SECRET, claims({ expiresAt: NOW }), clock)).toThrow(/expiresAt/);
        expect(() => issueCapabilityToken(SECRET, claims({ tool: '  ' }), clock)).toThrow(/tool/);
    });
});
