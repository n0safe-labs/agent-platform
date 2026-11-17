import { eventKind } from '@/lib/format';

/**
 * A readable title for an event type: the shared event-kind labels first, then a plain-language fallback so an unknown
 * `agent.foo_bar` never reaches the page as a raw identifier. The raw type stays available behind a detail control.
 */
export function eventLabel(type: string, level = 'info'): string {
    const title = eventKind(type, level).title;
    if (title !== type) return title;
    const words = type.split('.').filter(Boolean).join(' ').replace(/[_-]+/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : type;
}
