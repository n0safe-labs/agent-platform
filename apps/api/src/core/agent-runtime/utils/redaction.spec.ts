import { describe, expect, it } from 'vitest';
import { redactObject, redactSecrets, sanitizeError } from './redaction';

describe('redactSecrets', () => {
    it('removes secret-shaped substrings', () => {
        const text = 'token=ghp_abcdefghijklmnopqrstuvwxyz0123 and Bearer abcd1234efgh5678';
        const output = redactSecrets(text);
        expect(output).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123');
        expect(output).toContain('[redacted]');
    });

    it('removes known live secret values', () => {
        expect(redactSecrets('worker token is supersecrettoken', ['supersecrettoken'])).toBe(
            'worker token is [redacted]',
        );
    });

    it('redacts private keys', () => {
        const pem = '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----';
        expect(redactSecrets(pem)).toBe('[redacted]');
    });
});

describe('redactObject', () => {
    it('drops sensitive keys and scrubs nested strings', () => {
        const result = redactObject({
            token: 'abc',
            nested: { authorization: 'Bearer xyz', note: 'ghp_abcdefghijklmnopqrstuvwxyz0123' },
        }) as Record<string, unknown>;
        expect(result.token).toBe('[redacted]');
        expect((result.nested as Record<string, unknown>).authorization).toBe('[redacted]');
        expect(String((result.nested as Record<string, unknown>).note)).toContain('[redacted]');
    });
});

describe('sanitizeError', () => {
    it('returns a bounded, redacted message', () => {
        expect(sanitizeError(new Error('boom ghp_abcdefghijklmnopqrstuvwxyz0123'))).not.toContain('ghp_');
        expect(sanitizeError(new Error('x'.repeat(5000))).length).toBe(2000);
    });

    it('redacts agent-host connection tokens in URLs, CLI flags and WebSocket library errors', () => {
        const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
        const samples = [
            `ws://worker:8790/?tkn=${token}`,
            `ws://localhost:8790?tkn=${token}&x=1`,
            `code agent host --connection-token ${token} --port 8790`,
            `--connection-token=${token}`,
            `WebSocket connection to 'ws://agent-platform-ab12:8790/?tkn=${token}' failed: Failed to connect`,
        ];
        for (const sample of samples) {
            const out = redactSecrets(sample);
            expect(out, sample).not.toContain(token);
            expect(out).toContain('[redacted]');
        }
        // Surrounding context survives so the diagnostic stays useful.
        expect(redactSecrets(`ws://w:8790/?tkn=${token}`)).toBe('ws://w:8790/?tkn=[redacted]');
    });

    it('redacts known live secret values passed explicitly (e.g. base64 auth headers)', () => {
        const header = Buffer.from('x-access-token:ghs_secretvalue1234567890').toString('base64');
        expect(redactSecrets(`AUTHORIZATION: basic ${header}`, [header])).not.toContain(header);
    });
});
