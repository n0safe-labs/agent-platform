import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './encryption';

describe('secret encryption', () => {
    it('round-trips a secret', () => {
        const encrypted = encryptSecret('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END-----');
        expect(encrypted).not.toContain('PRIVATE KEY');
        expect(encrypted.split(':')).toHaveLength(4);
        expect(decryptSecret(encrypted)).toContain('PRIVATE KEY');
    });

    it('produces a different ciphertext each time (random salt/iv)', () => {
        expect(encryptSecret('same')).not.toBe(encryptSecret('same'));
    });

    it('rejects tampered payloads', () => {
        const encrypted = encryptSecret('secret');
        const parts = encrypted.split(':');
        // Flip the first byte of the ciphertext so the guaranteed GCM tag check fails.
        parts[3] = `${parts[3][0] === '0' ? '1' : '0'}${parts[3].slice(1)}`;
        expect(() => decryptSecret(parts.join(':'))).toThrow();
    });

    it('rejects malformed payloads', () => {
        expect(() => decryptSecret('nope')).toThrow('Invalid encrypted payload');
    });
});
