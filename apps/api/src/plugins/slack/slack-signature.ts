import { createHmac } from 'crypto';
import { safeEqual } from '@/core/auth/token';

/** Slack refuses deliveries older than five minutes; replaying an old one must fail too. */
export const MAX_SIGNATURE_AGE_SECONDS = 5 * 60;

/** `v0=<hex hmac of "v0:<timestamp>:<body>">`, the value Slack sends in `X-Slack-Signature`. */
export function slackSignature(secret: string, timestamp: string, rawBody: string): string {
    return `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`;
}

/**
 * Whether a slash command really came from Slack. The client is public, so the signing secret plus a fresh timestamp
 * are the only things that separate Slack from anyone who finds the URL.
 */
export function slackDeliveryAuthentic(
    secret: string,
    delivery: { headers: Record<string, string | undefined>; rawBody: string },
    nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
    if (!secret) return false;
    const timestamp = delivery.headers['x-slack-request-timestamp'];
    const signature = delivery.headers['x-slack-signature'];
    if (!timestamp || !signature) return false;
    const seconds = Number(timestamp);
    if (!Number.isFinite(seconds) || Math.abs(nowSeconds - seconds) > MAX_SIGNATURE_AGE_SECONDS) return false;
    return safeEqual(signature.trim(), slackSignature(secret, timestamp, delivery.rawBody));
}
