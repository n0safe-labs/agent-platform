/**
 * A read-only snapshot of a conversation, carried entirely in the share link. Nothing is stored on the server: the link is the
 * document, it expires on its own, and the recipient can import a copy into their own conversations.
 */

import { stripContext } from './assistant';
import { redactText, withoutArtifacts } from './share';

export const SNAPSHOT_VERSION = 1;
/** A link is a URL: keep the payload small enough for every browser and proxy. */
export const MAX_SNAPSHOT_MESSAGES = 60;
export const MAX_SNAPSHOT_MESSAGE_CHARS = 8000;
export const MAX_SNAPSHOT_CHARS = 24_000;

export const SHARE_TTLS = [
    { id: '1h', label: '1 hour', ms: 60 * 60 * 1000 },
    { id: '24h', label: '24 hours', ms: 24 * 60 * 60 * 1000 },
    { id: '7d', label: '7 days', ms: 7 * 24 * 60 * 60 * 1000 },
    { id: '30d', label: '30 days', ms: 30 * 24 * 60 * 60 * 1000 },
] as const;

export type ShareTtl = (typeof SHARE_TTLS)[number]['id'];

export function ttlMs(ttl: ShareTtl): number {
    return SHARE_TTLS.find((entry) => entry.id === ttl)?.ms ?? SHARE_TTLS[1].ms;
}

export interface SnapshotMessage {
    role: 'user' | 'assistant';
    content: string;
}

export interface ConversationSnapshot {
    v: typeof SNAPSHOT_VERSION;
    title: string;
    scope: string | null;
    createdAt: string;
    expiresAt: string;
    messages: SnapshotMessage[];
}

export interface SnapshotInput {
    title: string;
    scope?: string | null;
    messages: ReadonlyArray<{ role: string; content: string }>;
}

/**
 * The transcript as a redacted snapshot: only what the two people wrote, emails/credentials/paths masked, code left out, and
 * bounded so the link stays a link. Tool steps never go in (they can carry fetched pages and ids).
 */
export function buildSnapshot(input: SnapshotInput, options: { ttl?: ShareTtl; now?: Date } = {}): ConversationSnapshot {
    const now = options.now ?? new Date();
    const expiresAt = new Date(now.getTime() + ttlMs(options.ttl ?? '24h')).toISOString();
    const messages: SnapshotMessage[] = [];
    let total = 0;
    for (const message of input.messages) {
        if (message.role !== 'user' && message.role !== 'assistant') continue;
        if (messages.length >= MAX_SNAPSHOT_MESSAGES) break;
        const body = withoutArtifacts(stripContext(message.content ?? '')).trim();
        if (!body) continue;
        const text = redactText(body).slice(0, MAX_SNAPSHOT_MESSAGE_CHARS);
        if (!text) continue;
        if (total + text.length > MAX_SNAPSHOT_CHARS) break;
        total += text.length;
        messages.push({ role: message.role, content: text });
    }
    return {
        v: SNAPSHOT_VERSION,
        title: redactText(input.title.trim().slice(0, 160) || 'Conversation'),
        scope: input.scope?.trim() ? redactText(input.scope.trim().slice(0, 300)) : null,
        createdAt: now.toISOString(),
        expiresAt,
        messages,
    };
}

function toBase64Url(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token: string): string {
    const base = token.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base + '='.repeat((4 - (base.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

export function encodeSnapshot(snapshot: ConversationSnapshot): string {
    return toBase64Url(JSON.stringify(snapshot));
}

export function decodeSnapshot(token: string, now = new Date()): { ok: true; snapshot: ConversationSnapshot } | { ok: false; reason: string } {
    if (!token.trim()) return { ok: false, reason: 'This link has no conversation in it.' };
    let raw: unknown;
    try {
        raw = JSON.parse(fromBase64Url(token));
    } catch {
        return { ok: false, reason: 'This link is damaged or incomplete. Ask for a new one.' };
    }
    if (!raw || typeof raw !== 'object') return { ok: false, reason: 'This link is damaged or incomplete. Ask for a new one.' };
    const value = raw as Partial<ConversationSnapshot>;
    if (value.v !== SNAPSHOT_VERSION) return { ok: false, reason: 'This link was made by another version and cannot be opened.' };
    const expires = typeof value.expiresAt === 'string' ? new Date(value.expiresAt).getTime() : Number.NaN;
    if (Number.isNaN(expires)) return { ok: false, reason: 'This link has no valid expiry.' };
    if (expires <= now.getTime()) return { ok: false, reason: 'This link has expired. Ask the person who shared it for a new one.' };
    if (!Array.isArray(value.messages)) return { ok: false, reason: 'This link has no conversation in it.' };
    const messages = value.messages.flatMap((message) => {
        if (!message || (message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') return [];
        return [{ role: message.role, content: message.content }];
    });
    return {
        ok: true,
        snapshot: {
            v: SNAPSHOT_VERSION,
            title: typeof value.title === 'string' && value.title.trim() ? value.title.slice(0, 160) : 'Conversation',
            scope: typeof value.scope === 'string' && value.scope.trim() ? value.scope.slice(0, 300) : null,
            createdAt: typeof value.createdAt === 'string' ? value.createdAt : now.toISOString(),
            expiresAt: value.expiresAt!,
            messages,
        },
    };
}

/** The read-only address; the origin is the dashboard's own. */
export function shareUrl(token: string, origin = typeof window === 'undefined' ? '' : window.location.origin): string {
    return `${origin}/chat?${new URLSearchParams({ s: token }).toString()}`;
}

/** "Expires in 3 hours" / "Expired": what the person is about to send. */
export function expiryLabel(snapshot: Pick<ConversationSnapshot, 'expiresAt'>, now = new Date()): string {
    const left = new Date(snapshot.expiresAt).getTime() - now.getTime();
    if (!Number.isFinite(left)) return 'No expiry';
    if (left <= 0) return 'Expired';
    const minutes = Math.round(left / 60_000);
    if (minutes < 60) return `Expires in ${minutes} min`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `Expires in ${hours} h`;
    return `Expires in ${Math.round(hours / 24)} days`;
}
