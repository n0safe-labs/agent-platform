/**
 * Mention parsing for trigger detection ("@my-agent" in an issue or PR body /
 * comment, like tagging the Copilot bot).
 *
 * Pure and unit tested. Handles are compared case-insensitively and normalized
 * with a leading "@".
 */

const MENTION_RE = /@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g;

export function normalizeHandle(handle: string): string {
    const trimmed = handle.trim();
    return (trimmed.startsWith('@') ? trimmed : `@${trimmed}`).toLowerCase();
}

export function parseMentions(text: string | null | undefined): string[] {
    if (!text) return [];
    const found = new Set<string>();
    for (const match of text.matchAll(MENTION_RE)) {
        found.add(`@${match[1].toLowerCase()}`);
    }
    return [...found];
}

/** True when any configured handle is mentioned in `text`. */
export function isMentioned(text: string | null | undefined, handles: readonly string[]): boolean {
    if (!handles.length) return false;
    const mentioned = new Set(parseMentions(text));
    return handles.some((handle) => mentioned.has(normalizeHandle(handle)));
}

/** The configured handles that appear in `text`. */
export function matchedHandles(text: string | null | undefined, handles: readonly string[]): string[] {
    const mentioned = new Set(parseMentions(text));
    return handles.map(normalizeHandle).filter((handle) => mentioned.has(handle));
}
