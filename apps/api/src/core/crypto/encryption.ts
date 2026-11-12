import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto';

/**
 * AES-256-GCM encryption for stored GitHub App credentials.
 *
 * Key source: `AGENT_ENCRYPTION_KEY` (64 hex). When absent, a fixed development
 * key is used outside production; in production a missing key is a hard error
 * (stored credentials must never be protected by a publicly known constant).
 */

const IV_LENGTH = 12;
const SALT_LENGTH = 16;

function keyFor(salt: Buffer): Buffer {
    const raw = process.env.AGENT_ENCRYPTION_KEY;
    if (raw && /^[0-9a-fA-F]{64}$/.test(raw)) {
        return Buffer.from(raw, 'hex');
    }
    if (process.env.NODE_ENV === 'production') {
        throw new Error('AGENT_ENCRYPTION_KEY (64 hex chars) is required in production');
    }
    return scryptSync('agent-platform-dev-key', salt, 32);
}

/** Returns `salt:iv:authTag:ciphertext`, all hex. */
export function encryptSecret(plain: string): string {
    const salt = randomBytes(SALT_LENGTH);
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', keyFor(salt), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [salt.toString('hex'), iv.toString('hex'), cipher.getAuthTag().toString('hex'), data.toString('hex')].join(
        ':',
    );
}

export function decryptSecret(payload: string): string {
    const [saltHex, ivHex, tagHex, dataHex] = payload.split(':');
    if (!saltHex || !ivHex || !tagHex || !dataHex) {
        throw new Error('Invalid encrypted payload');
    }
    const salt = Buffer.from(saltHex, 'hex');
    const decipher = createDecipheriv('aes-256-gcm', keyFor(salt), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

/** Present the last 4 characters of a secret for the UI, never the value. */
export function secretHint(payload: string | null | undefined): string | null {
    if (!payload) return null;
    return '••••';
}
