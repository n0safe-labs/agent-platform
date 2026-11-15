/**
 * Notices the built-in agent raises about how its own run is going: its context was compacted, it was repeating itself, the step
 * budget is running low, it was reminded to check its work. They are information for the people watching the session, so they are
 * validated and capped like everything else the worker sends.
 */
export const NOTICE_KINDS = ['context_compacted', 'repeated_call', 'repeated_error', 'budget_remaining', 'budget_wrap_up', 'final_steps', 'self_check'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface AgentNotice {
    kind: NoticeKind;
    text: string;
    step: number | null;
    /** `context_compacted` only. */
    stubbed?: number;
    summarised?: boolean;
    tokensBefore?: number;
    tokensAfter?: number;
    summary?: string;
    /** `self_check` only. */
    files?: string[];
}

const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined);
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function parseAgentNotice(raw: unknown): AgentNotice | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const kind = NOTICE_KINDS.find((candidate) => candidate === value.kind);
    if (!kind) return null;
    const notice: AgentNotice = { kind, text: text(value.text, 400), step: count(value.step) ?? null };
    if (kind === 'context_compacted') {
        notice.stubbed = count(value.stubbed) ?? 0;
        notice.summarised = value.summarised === true;
        notice.tokensBefore = count(value.tokensBefore);
        notice.tokensAfter = count(value.tokensAfter);
        const summary = text(value.summary, 1200);
        if (summary) notice.summary = summary;
        if (!notice.text) notice.text = `Context compacted${notice.tokensBefore && notice.tokensAfter ? `: about ${notice.tokensBefore} → ${notice.tokensAfter} tokens` : ''}`;
    }
    if (kind === 'self_check') {
        notice.files = (Array.isArray(value.files) ? value.files : []).filter((file): file is string => typeof file === 'string').slice(0, 20).map((file) => file.slice(0, 200));
    }
    return notice.text || kind === 'context_compacted' ? notice : { ...notice, text: kind.replace(/_/g, ' ') };
}
