import { describe, expect, it } from 'vitest';
import { AuditLedger } from './audit';
import { SecretsBroker } from './secrets';

const SECRET = 'super-secret-value';

function ledger(options: ConstructorParameters<typeof AuditLedger>[0] = {}) {
    let now = 1_000;
    const audit = new AuditLedger({ clock: () => now, ...options });
    return { audit, advance: (ms: number) => (now += ms), at: () => now };
}

describe('AuditLedger', () => {
    it('appends monotonically sequenced records with timestamps', () => {
        const { audit, advance } = ledger();
        const first = audit.append({ jobId: 'job-1', projectId: 'proj-1', tool: 'repo.read', outcome: 'allowed' });
        advance(50);
        const second = audit.append({ jobId: 'job-1', projectId: 'proj-1', tool: 'repo.read', outcome: 'denied', reason: 'nope' });

        expect(first).toMatchObject({ seq: 1, at: 1_000, outcome: 'allowed' });
        expect(second).toMatchObject({ seq: 2, at: 1_050, outcome: 'denied', reason: 'nope' });
        expect(audit.lastSeq()).toBe(2);
    });

    it('redacts secret patterns, sensitive keys and injected secret values', () => {
        const secrets = new SecretsBroker();
        secrets.register({ name: 'TOKEN', projectId: 'proj-1', tool: 'repo.read', value: SECRET });
        const { audit } = ledger({ redactor: (text) => secrets.redact(text) });

        const record = audit.append({
            jobId: 'job-1',
            projectId: 'proj-1',
            tool: 'repo.read',
            outcome: 'allowed',
            reason: `failed with ${SECRET}`,
            detail: {
                password: 'hunter2',
                nested: { note: SECRET, authorization: 'Bearer abcdefghijklmnop' },
                github: 'ghp_abcdefghijklmnopqrstuvwxyz',
            },
        });

        expect(record.reason).toContain('[redacted]');
        expect(record.detail).toContain('[redacted]');
        expect(record.detail).not.toContain(SECRET);
        expect(record.detail).not.toContain('hunter2');
        expect(record.detail).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz');
    });

    it('bounds retention and keeps sequence numbers monotonic', () => {
        const { audit } = ledger({ maxRecords: 2 });
        audit.append({ jobId: 'j', projectId: 'p', tool: 't', outcome: 'allowed' });
        audit.append({ jobId: 'j', projectId: 'p', tool: 't', outcome: 'allowed' });
        audit.append({ jobId: 'j', projectId: 'p', tool: 't', outcome: 'allowed' });
        expect(audit.size()).toBe(2);
        expect(audit.list().map((record) => record.seq)).toEqual([2, 3]);
    });

    it('filters and returns copies', () => {
        const { audit } = ledger();
        audit.append({ jobId: 'job-1', projectId: 'p', tool: 'a', outcome: 'allowed' });
        audit.append({ jobId: 'job-2', projectId: 'p', tool: 'b', outcome: 'denied' });
        audit.append({ jobId: 'job-2', projectId: 'p', tool: 'a', outcome: 'error' });

        expect(audit.list({ jobId: 'job-2' })).toHaveLength(2);
        expect(audit.list({ tool: 'a' }).map((record) => record.seq)).toEqual([1, 3]);
        expect(audit.list({ sinceSeq: 2 }).map((record) => record.seq)).toEqual([2, 3]);
        expect(audit.list({ limit: 1 }).map((record) => record.seq)).toEqual([3]);

        const copy = audit.list()[0];
        copy.reason = 'mutated';
        expect(audit.list()[0].reason).toBeUndefined();
    });

    it('bounds detail size and validates outcomes', () => {
        const { audit } = ledger({ maxDetailChars: 20 });
        const record = audit.append({
            jobId: 'j',
            projectId: 'p',
            tool: 't',
            outcome: 'allowed',
            detail: { long: 'x'.repeat(100) },
        });
        expect(record.detail?.length).toBeLessThanOrEqual(20);
        expect(() => audit.append({ jobId: 'j', projectId: 'p', tool: 't', outcome: 'maybe' as never })).toThrow(
            /outcome/,
        );
        expect(() => new AuditLedger({ maxRecords: 0 })).toThrow(/maxRecords/);
    });
});
