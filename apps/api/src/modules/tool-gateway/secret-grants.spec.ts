import { describe, expect, it } from 'vitest';
import { JitSecretLedger, type SecretGrantEvent } from './secret-grants';

const grant = (ledger: JitSecretLedger, patch: Partial<Parameters<JitSecretLedger['request']>[0]> = {}) =>
    ledger.request({ name: 'NPM_TOKEN', projectId: 'proj-1', ttlMs: 60_000, value: 'super-secret-value', ...patch });

describe('JitSecretLedger', () => {
    it('grants, consumes and revokes a one-run secret', () => {
        const events: SecretGrantEvent[] = [];
        let now = 1_000;
        const ledger = new JitSecretLedger({ clock: () => now, random: () => 0.5, onEvent: (event) => events.push(event) });
        const view = grant(ledger, { oneRun: true, jobId: 'job-1' });
        expect(view).not.toHaveProperty('value');

        expect(ledger.consume('NPM_TOKEN', 'proj-1', 'job-1')).toEqual({ ok: true, value: 'super-secret-value' });
        expect(ledger.consume('NPM_TOKEN', 'proj-1', 'job-1')).toEqual({ ok: false, reason: 'used' });
        expect(events.map((event) => event.type)).toEqual(['granted', 'used', 'revoked']);
    });

    it('keeps a reusable grant until it expires, then auto-revokes it', () => {
        let now = 1_000;
        const ledger = new JitSecretLedger({ clock: () => now });
        grant(ledger, { ttlMs: 500 });
        expect(ledger.list()[0]).toMatchObject({ usedAt: null, revokedAt: null });
        now += 600;
        expect(ledger.list()[0]).toMatchObject({ revokedBy: 'expiry' });
        expect(ledger.consume('NPM_TOKEN', 'proj-1')).toEqual({ ok: false, reason: 'expired' });
    });

    it('does not let another project or job use the grant', () => {
        const ledger = new JitSecretLedger({ clock: () => 1_000 });
        grant(ledger, { jobId: 'job-1' });
        expect(ledger.consume('NPM_TOKEN', 'proj-2')).toEqual({ ok: false, reason: 'not-found' });
        expect(ledger.consume('NPM_TOKEN', 'proj-1', 'job-2')).toEqual({ ok: false, reason: 'not-found' });
    });

    it('revokes explicitly and refuses invalid requests', () => {
        const ledger = new JitSecretLedger({ clock: () => 1_000 });
        const view = grant(ledger);
        expect(ledger.revoke(view.id, 'admin')).toBe(true);
        expect(ledger.revoke(view.id, 'admin')).toBe(false);
        expect(() => grant(ledger, { name: 'bad-name' })).toThrow(/environment variable/);
        expect(() => grant(ledger, { value: 'x' })).toThrow(/at least/);
        expect(() => grant(ledger, { ttlMs: 0 })).toThrow(/TTL/);
    });
});
