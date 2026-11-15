import { describe, expect, it } from 'vitest';
import { CapabilityBroker } from './capability';

const SECRET = 'test-capability-secret-16';
const NOW = 1_700_000_000_000;

function setup(options: { maxTrackedTokens?: number } = {}) {
    let now = NOW;
    const broker = new CapabilityBroker(SECRET, { clock: () => now, ...options });
    return { broker, advance: (ms: number) => (now += ms) };
}

const issueInput = {
    jobId: 'job-1',
    projectId: 'proj-1',
    tool: 'repo.read',
    ttlMs: 60_000,
    limits: { calls: 2, bytes: 1_000 },
};

describe('CapabilityBroker', () => {
    it('issues and verifies scoped tokens', () => {
        const { broker } = setup();
        const token = broker.issue(issueInput);
        const checked = broker.verify(token, { tool: 'repo.read', jobId: 'job-1', projectId: 'proj-1' });
        expect(checked).toMatchObject({ ok: true, remainingCalls: 2 });
        if (checked.ok) {
            expect(checked.claims).toMatchObject({ jobId: 'job-1', projectId: 'proj-1', tool: 'repo.read' });
            expect(checked.claims.expiresAt).toBe(NOW + 60_000);
        }
    });

    it('enforces expiry and tool/job/project scope', () => {
        const { broker, advance } = setup();
        const token = broker.issue(issueInput);
        expect(broker.verify(token, { tool: 'repo.write' })).toEqual({ ok: false, reason: 'tool-mismatch' });
        expect(broker.verify(token, { jobId: 'job-2' })).toEqual({ ok: false, reason: 'job-mismatch' });
        expect(broker.verify(token, { projectId: 'proj-2' })).toEqual({ ok: false, reason: 'project-mismatch' });

        advance(59_999);
        expect(broker.verify(token).ok).toBe(true);
        advance(1);
        expect(broker.verify(token)).toEqual({ ok: false, reason: 'expired' });
    });

    it('charges one call per consume and reports the remaining budget', () => {
        const { broker } = setup();
        const token = broker.issue(issueInput);
        expect(broker.consume(token)).toMatchObject({ ok: true, remainingCalls: 1 });
        expect(broker.consume(token)).toMatchObject({ ok: true, remainingCalls: 0 });
        expect(broker.consume(token)).toEqual({ ok: false, reason: 'calls-exhausted' });
        expect(broker.usedCalls(token)).toBe(2);
    });

    it('treats a token without a call limit as unlimited', () => {
        const { broker } = setup();
        const token = broker.issue({ ...issueInput, limits: undefined });
        for (let index = 0; index < 5; index += 1) {
            expect(broker.consume(token)).toMatchObject({ ok: true, remainingCalls: null });
        }
    });

    it('rejects malformed tokens and resets usage', () => {
        const { broker } = setup();
        const token = broker.issue(issueInput);
        expect(broker.verify('bad-token')).toMatchObject({ ok: false, reason: 'malformed' });
        broker.consume(token);
        expect(broker.usedCalls(token)).toBe(1);
        broker.reset();
        expect(broker.usedCalls(token)).toBe(0);
        expect(broker.consume(token)).toMatchObject({ ok: true, remainingCalls: 1 });
    });

    it('fails closed when the token tracking table is full', () => {
        const { broker } = setup({ maxTrackedTokens: 1 });
        const first = broker.issue(issueInput);
        const second = broker.issue({ ...issueInput, jti: 'second' });
        expect(broker.consume(first).ok).toBe(true);
        expect(broker.consume(second)).toEqual({ ok: false, reason: 'token-tracking-full' });
    });

    it('validates issuance and construction', () => {
        expect(() => new CapabilityBroker('short')).toThrow(/at least 16/);
        const { broker } = setup();
        expect(() => broker.issue({ ...issueInput, ttlMs: 0 })).toThrow(/ttlMs/);
        expect(() => broker.issue({ ...issueInput, tool: '  ' })).toThrow(/tool/);
    });
});
