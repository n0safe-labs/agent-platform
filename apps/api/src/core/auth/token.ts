import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/** 32 random bytes, URL-safe. With this much entropy a plain SHA-256 is a sound at-rest hash. */
export function generateToken(prefix = ''): string {
    return `${prefix}${randomBytes(32).toString('base64url')}`;
}

export function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

/** Short display prefix so a token can be recognised in lists without storing it. */
export function tokenPrefix(token: string): string {
    return token.slice(0, 8);
}

/** Constant-time string comparison (length-safe). */
export function safeEqual(a: string, b: string): boolean {
    const left = createHash('sha256').update(a).digest();
    const right = createHash('sha256').update(b).digest();
    return timingSafeEqual(left, right);
}
