import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const PLATFORM_TOKEN_TTL_SECONDS = 24 * 60 * 60;

/** HMAC key for platform tokens: derived from the encryption key when there is one, else random for this process. */
let processSecret: Buffer | null = null;
export function secretFrom(encryptionKey: string | undefined, purpose: string): Buffer {
    if (encryptionKey) return createHmac('sha256', Buffer.from(encryptionKey, 'hex')).update(purpose).digest();
    processSecret ??= randomBytes(32);
    return createHmac('sha256', processSecret).update(purpose).digest();
}

const mac = (secret: Buffer, payload: string): string => createHmac('sha256', secret).update(payload).digest('hex');

/** `<jobId>.<expiryEpochSeconds>.<hexmac>` */
export function signPlatformToken(secret: Buffer, jobId: string, nowMs: number = Date.now(), ttlSeconds: number = PLATFORM_TOKEN_TTL_SECONDS): string {
    const expiry = Math.floor(nowMs / 1000) + ttlSeconds;
    const payload = `${jobId}.${expiry}`;
    return `${payload}.${mac(secret, payload)}`;
}

/** The job id the token was issued for, or null when it is malformed, tampered with or expired. Constant-time compare. */
export function verifyPlatformToken(secret: Buffer, token: string, nowMs: number = Date.now()): string | null {
    const match = /^([0-9a-fA-F-]{8,64})\.(\d{1,12})\.([0-9a-f]{64})$/.exec(token);
    if (!match) return null;
    const [, jobId, expiry, given] = match;
    const expected = mac(secret, `${jobId}.${expiry}`);
    if (!timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'))) return null;
    if (Number(expiry) * 1000 < nowMs) return null;
    return jobId;
}

/** Short-lived signed token for a panel frame: binds plugin, panel and viewer name. Format `<expiry>.<hexmac>`. */
export function signFrameToken(secret: Buffer, bind: { pluginId: string; panelId: string; viewer: string; jobId?: string }, nowMs: number = Date.now(), ttlSeconds = 60): string {
    const expiry = Math.floor(nowMs / 1000) + ttlSeconds;
    const payload = JSON.stringify([expiry, bind.pluginId, bind.panelId, bind.viewer, bind.jobId ?? '']);
    return `${expiry}.${mac(secret, payload)}`;
}

export function verifyFrameToken(secret: Buffer, token: string, bind: { pluginId: string; panelId: string; viewer: string; jobId?: string }, nowMs: number = Date.now()): boolean {
    const match = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token);
    if (!match) return false;
    const expected = mac(secret, JSON.stringify([Number(match[1]), bind.pluginId, bind.panelId, bind.viewer, bind.jobId ?? '']));
    if (!timingSafeEqual(Buffer.from(match[2], 'hex'), Buffer.from(expected, 'hex'))) return false;
    return Number(match[1]) * 1000 >= nowMs;
}
