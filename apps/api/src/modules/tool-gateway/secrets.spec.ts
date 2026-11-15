import { describe, expect, it } from 'vitest';
import { SecretsBroker } from './secrets';

const VALUE = 'super-secret-value';

function broker() {
    const secrets = new SecretsBroker();
    secrets.register({ name: 'GITHUB_TOKEN', projectId: 'proj-1', tool: 'repo.read', value: VALUE, description: 'read token' });
    return secrets;
}

describe('SecretsBroker', () => {
    it('resolves only for the exact name/project/tool scope', () => {
        const secrets = broker();
        expect(secrets.resolve('GITHUB_TOKEN', 'proj-1', 'repo.read')).toEqual({ ok: true, value: VALUE });
        expect(secrets.resolve('GITHUB_TOKEN', 'proj-1', 'repo.write')).toEqual({ ok: false, reason: 'forbidden' });
        expect(secrets.resolve('GITHUB_TOKEN', 'proj-2', 'repo.read')).toEqual({ ok: false, reason: 'not-found' });
        expect(secrets.resolve('MISSING', 'proj-1', 'repo.read')).toEqual({ ok: false, reason: 'not-found' });
    });

    it('lists metadata without values and serializes without values', () => {
        const secrets = broker();
        const listing = secrets.list();
        expect(listing).toEqual([
            { name: 'GITHUB_TOKEN', projectId: 'proj-1', tool: 'repo.read', description: 'read token' },
        ]);
        expect(JSON.stringify(secrets)).not.toContain(VALUE);
        expect(JSON.stringify(secrets.list())).not.toContain(VALUE);
        expect(secrets.list({ tool: 'repo.write' })).toEqual([]);
    });

    it('redacts registered values from text', () => {
        const secrets = broker();
        secrets.register({ name: 'NPM_TOKEN', projectId: 'proj-1', tool: 'shell.run', value: 'npm-token-123' });
        const redacted = secrets.redact(`token=${VALUE} and npm-token-123`);
        expect(redacted).toBe('token=[redacted] and [redacted]');
        expect(redacted).not.toContain(VALUE);
    });

    it('rejects duplicates and weak registrations', () => {
        const secrets = broker();
        expect(() =>
            secrets.register({ name: 'GITHUB_TOKEN', projectId: 'proj-1', tool: 'repo.read', value: 'other-value' }),
        ).toThrow(/already registered/);
        expect(() => secrets.register({ name: '', projectId: 'p', tool: 't', value: VALUE })).toThrow(/name/);
        expect(() => secrets.register({ name: 'X', projectId: 'p', tool: 't', value: 'abc' })).toThrow(/at least/);
        expect(secrets.size()).toBe(1);
    });
});
