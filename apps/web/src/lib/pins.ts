/** Messages pinned in a conversation: what the header popover lists, kept in localStorage per conversation. */

import { stripContext } from './assistant';

export interface PinnedMessage {
    id: string;
    role: string;
    /** One line of what the message says, for the popover. */
    preview: string;
    createdAt: string;
}

/** Enough for a conversation; older pins fall off. */
export const MAX_PINNED = 20;

const PREFIX = 'ap-assistant-pins:';

/** One tidy line of a message, never the page context the person did not write. */
export function pinPreview(content: string, max = 140): string {
    const text = stripContext(content ?? '').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The pins with `message` first; pinning the same message twice keeps one entry. */
export function pinMessage(pins: readonly PinnedMessage[], message: { id: string; role: string; content: string; createdAt?: string }, max = MAX_PINNED): PinnedMessage[] {
    const entry: PinnedMessage = { id: message.id, role: message.role, preview: pinPreview(message.content), createdAt: message.createdAt ?? '' };
    return [entry, ...pins.filter((pin) => pin.id !== message.id)].slice(0, max);
}

export function unpinMessage(pins: readonly PinnedMessage[], id: string): PinnedMessage[] {
    return pins.filter((pin) => pin.id !== id);
}

export function isPinned(pins: readonly PinnedMessage[], id: string): boolean {
    return pins.some((pin) => pin.id === id);
}

const isPin = (value: unknown): value is PinnedMessage => {
    if (typeof value !== 'object' || value === null) return false;
    const pin = value as Record<string, unknown>;
    return typeof pin.id === 'string' && typeof pin.role === 'string' && typeof pin.preview === 'string' && typeof pin.createdAt === 'string';
};

export function readPins(conversationId: string | null | undefined): PinnedMessage[] {
    if (!conversationId || typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(`${PREFIX}${conversationId}`);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter(isPin).slice(0, MAX_PINNED) : [];
    } catch {
        return [];
    }
}

export function writePins(conversationId: string | null | undefined, pins: readonly PinnedMessage[]): void {
    if (!conversationId || typeof window === 'undefined') return;
    try {
        if (pins.length) window.localStorage.setItem(`${PREFIX}${conversationId}`, JSON.stringify(pins));
        else window.localStorage.removeItem(`${PREFIX}${conversationId}`);
    } catch {
        /* storage blocked */
    }
}
