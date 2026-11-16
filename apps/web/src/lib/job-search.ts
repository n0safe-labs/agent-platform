/**
 * Global session search, client side: the shapes the API returns and how hits become grouped results and a
 * transcript jump target. The API does the bounded reading; this file is pure so the grouping is tested.
 */
import type { TranscriptItem } from './session';

export type SessionSearchKind = 'message' | 'tool' | 'error' | 'question' | 'event';

export type SessionSearchHit = {
    jobId: string;
    jobTitle: string | null;
    sourceRef: string;
    repositoryFullName: string;
    state: string;
    role: string;
    eventId: string;
    seq: number;
    type: string;
    level: string;
    kind: SessionSearchKind;
    message: string;
    snippet: string;
    at: string;
    toolCallId: string | null;
};

export type SessionSearchResult = {
    query: string;
    hits: SessionSearchHit[];
    total: number;
    limit: number;
    truncated: boolean;
};

export type SearchGroup = {
    jobId: string;
    jobTitle: string | null;
    sourceRef: string;
    repositoryFullName: string;
    state: string;
    role: string;
    matches: SessionSearchHit[];
    total: number;
};

/** Hits arrive newest first; grouping keeps that order and caps what one job shows without losing its real count. */
export function groupSessionHits(hits: readonly SessionSearchHit[], perJob = 5): SearchGroup[] {
    const groups = new Map<string, SearchGroup>();
    for (const hit of hits) {
        const existing = groups.get(hit.jobId);
        if (existing) {
            existing.total += 1;
            if (existing.matches.length < perJob) existing.matches.push(hit);
            continue;
        }
        groups.set(hit.jobId, {
            jobId: hit.jobId,
            jobTitle: hit.jobTitle,
            sourceRef: hit.sourceRef,
            repositoryFullName: hit.repositoryFullName,
            state: hit.state,
            role: hit.role,
            matches: [hit],
            total: 1,
        });
    }
    return [...groups.values()];
}

/** The search URL with every filter the API understands; empty filters are omitted. */
export function sessionSearchUrl(base: string, input: { query: string; repositoryFullName?: string; role?: string; state?: string; limit?: number }): string {
    const params = new URLSearchParams({ query: input.query });
    if (input.repositoryFullName) params.set('repositoryFullName', input.repositoryFullName);
    if (input.role) params.set('role', input.role);
    if (input.state) params.set('state', input.state);
    if (input.limit) params.set('limit', String(input.limit));
    return `${base}/agent-jobs/search?${params.toString()}`;
}

/** The parameters that take a reader from a hit back to the event. */
export const hitNav = (hit: Pick<SessionSearchHit, 'eventId' | 'toolCallId' | 'at'>): { event: string; at: string; tool?: string } => ({
    event: hit.eventId,
    at: hit.at,
    ...(hit.toolCallId ? { tool: hit.toolCallId } : {}),
});

type AnchorItem = Pick<TranscriptItem, 'key' | 'at'> & { kind?: string; tool?: { id?: string } };

/**
 * The transcript row a search hit points at. A tool call is addressed by its call id; a message, notice, question or
 * card by the event that created it. When that exact row is not in the transcript (a streamed delta, a folded event),
 * the nearest row in time is the honest answer.
 */
export function anchorForEvent(
    items: readonly AnchorItem[],
    hit: { eventId: string; toolCallId?: string | null; at?: string },
): string | null {
    if (!items.length) return null;
    if (hit.toolCallId) {
        const id = `tool-${hit.toolCallId}`;
        if (items.some((item) => item.key === `t-${hit.toolCallId}`)) return id;
    }
    for (const prefix of ['m', 'n', 'p', 'q', 'r']) {
        const key = `${prefix}-${hit.eventId}`;
        if (items.some((item) => item.key === key)) return `item-${key}`;
    }
    const at = hit.at ? Date.parse(hit.at) : Number.NaN;
    if (!Number.isFinite(at)) return null;
    let best = items[0]!;
    let distance = Math.abs(Date.parse(best.at) - at);
    for (const item of items) {
        const value = Date.parse(item.at);
        if (!Number.isFinite(value)) continue;
        const next = Math.abs(value - at);
        if (next < distance) {
            best = item;
            distance = next;
        }
    }
    return best.kind === 'tool' && best.tool?.id ? `tool-${best.tool.id}` : `item-${best.key}`;
}
