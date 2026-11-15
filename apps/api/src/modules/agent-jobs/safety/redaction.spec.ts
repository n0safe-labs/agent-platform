import { describe, expect, it } from 'vitest';
import { redactSecrets } from './redaction';

const PRIVATE_KEY = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEA1234', '-----END RSA PRIVATE KEY-----'].join('\n');

describe('redactSecrets', () => {
    it('redacts a bearer token and keeps the scheme word', () => {
        const result = redactSecrets('Authorization: Bearer abcdefgh12345678');
        expect(result.text).toBe('Authorization: Bearer [REDACTED:bearer-token]');
        expect(result.counts).toEqual({ 'bearer-token': 1 });
        expect(result.total).toBe(1);
    });

    it('redacts api key assignments without dropping the key name', () => {
        const result = redactSecrets('config: apiKey = "abcd1234efgh5678"');
        expect(result.text).toBe('config: apiKey = [REDACTED:api-key]');
        expect(result.counts).toEqual({ 'api-key': 1 });
    });

    it('redacts private key blocks, JWTs, AWS keys, GitHub and Slack tokens', () => {
        const text = [
            PRIVATE_KEY,
            'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N',
            'aws AKIAIOSFODNN7EXAMPLE',
            'ghp_abcdefghijklmnopqrstuvwxyz0123',
            'xoxb-1234567890-abcdefghij',
        ].join('\n');
        const result = redactSecrets(text);
        expect(result.counts).toMatchObject({
            'private-key': 1,
            jwt: 1,
            'aws-access-key': 1,
            'github-token': 1,
            'slack-token': 1,
        });
        expect(result.text).not.toContain('MIIEowIBAAKCAQEA1234');
        expect(result.text).not.toContain('AKIAIOSFODNN7EXAMPLE');
    });

    it('redacts connection strings with embedded passwords', () => {
        const result = redactSecrets('DATABASE_URL=postgresql://user:pa55word@db.internal:5432/app');
        expect(result.text).toBe('DATABASE_URL=[REDACTED:connection-string]');
        expect(result.counts).toEqual({ 'connection-string': 1 });
    });

    it('counts every occurrence and leaves ordinary text untouched', () => {
        const result = redactSecrets('Bearer abcdefgh12345678 and Bearer zyxwvuts87654321');
        expect(result.counts).toEqual({ 'bearer-token': 2 });
        expect(result.total).toBe(2);

        const clean = redactSecrets('normal log line: tool fetch_repo finished in 120ms');
        expect(clean.text).toBe('normal log line: tool fetch_repo finished in 120ms');
        expect(clean.total).toBe(0);
    });

    it('never returns the secret text in its output', () => {
        const secrets = ['Bearer abcdefgh12345678', 'apiKey="abcd1234efgh5678"', 'postgresql://u:supersecret@h/db', PRIVATE_KEY];
        for (const secret of secrets) {
            const serialized = JSON.stringify(redactSecrets(secret));
            expect(serialized).not.toContain('abcdefgh12345678');
            expect(serialized).not.toContain('abcd1234efgh5678');
            expect(serialized).not.toContain('supersecret');
            expect(serialized).not.toContain('MIIEowIBAAKCAQEA1234');
        }
    });
});
