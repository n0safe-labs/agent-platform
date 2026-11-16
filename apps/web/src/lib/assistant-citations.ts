/** Where an answer came from: the jobs, knowledge hits and memories its tools used. Pure: no React, no network. */

export type CitationKind = 'job' | 'knowledge' | 'memory';

export interface Citation {
    kind: CitationKind;
    /** Stable key inside the kind: dedupes the same job/hit/memory used twice. */
    id: string;
    title: string;
    /** Dashboard or external address, when there is one. */
    href: string | null;
    /** One line of context: state, source, or what the memory says. */
    detail: string | null;
}

interface CitationMessage {
    content?: string | null;
    toolName?: string | null;
    tool?: { name?: string | null; args?: Record<string, unknown> | null; card?: unknown } | null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const jobCitation = (value: unknown): Citation | null => {
    if (typeof value !== 'object' || value === null) return null;
    const job = value as { id?: unknown; title?: unknown; state?: unknown; role?: unknown; href?: unknown; repository?: unknown };
    const id = text(job.id);
    if (!id) return null;
    return { kind: 'job', id, title: text(job.title) || `Job ${id.slice(0, 8)}`, href: text(job.href) || `/jobs/${id}`, detail: text(job.state) || text(job.repository) || null };
};

const knowledgeCitation = (value: unknown): Citation | null => {
    if (typeof value !== 'object' || value === null) return null;
    const hit = value as { title?: unknown; source?: unknown; url?: unknown; snippet?: unknown };
    const title = text(hit.title);
    if (!title) return null;
    const url = text(hit.url);
    const source = text(hit.source);
    return { kind: 'knowledge', id: url || `${source}|${title}`, title, href: url || null, detail: source || text(hit.snippet) || null };
};

const memoryCitation = (value: unknown): Citation | null => {
    if (typeof value !== 'object' || value === null) return null;
    const memory = value as { title?: unknown; detail?: unknown; scope?: unknown };
    const title = text(memory.title);
    if (!title) return null;
    return { kind: 'memory', id: title.toLowerCase(), title, href: null, detail: text(memory.detail) || text(memory.scope) || null };
};

/** Everything the tools of these messages touched, once, in first-seen order. */
export function collectCitations(messages: ReadonlyArray<CitationMessage>): Citation[] {
    const found = new Map<string, Citation>();
    const add = (citation: Citation | null) => {
        if (!citation) return;
        const key = `${citation.kind}:${citation.id}`;
        if (!found.has(key)) found.set(key, citation);
    };
    for (const message of messages) {
        const card = message.tool?.card as { type?: unknown; job?: unknown; items?: unknown; jobId?: unknown; title?: unknown; hits?: unknown; what?: unknown; detail?: unknown } | null | undefined;
        if (card) {
            if (card.type === 'job') add(jobCitation(card.job));
            if (card.type === 'jobs' && Array.isArray(card.items)) for (const item of card.items) add(jobCitation(item));
            if (card.type === 'proposal' && text(card.jobId)) add(jobCitation({ id: card.jobId, title: card.title }));
            if (card.type === 'knowledge' && Array.isArray(card.hits)) for (const hit of card.hits) add(knowledgeCitation(hit));
            if (card.type === 'saved' && card.what === 'memory') add(memoryCitation({ title: card.title, detail: card.detail }));
        }
        const name = text(message.tool?.name ?? message.toolName).toLowerCase();
        const args = message.tool?.args ?? {};
        if (/memor|remember/.test(name)) add(memoryCitation({ title: args.title ?? args.key ?? args.scope, detail: args.body ?? args.value }));
    }
    return [...found.values()];
}

export const CITATION_LABEL: Record<CitationKind, string> = { job: 'Jobs', knowledge: 'Knowledge', memory: 'Memories' };

/** Citations grouped for the "Sources" drawer; empty kinds are left out. */
export function groupCitations(citations: ReadonlyArray<Citation>): Array<{ kind: CitationKind; label: string; items: Citation[] }> {
    const order: CitationKind[] = ['job', 'knowledge', 'memory'];
    return order.map((kind) => ({ kind, label: CITATION_LABEL[kind], items: citations.filter((citation) => citation.kind === kind) })).filter((group) => group.items.length > 0);
}

/** "3 sources", "1 source": the collapsed label. */
export function citationsSummary(citations: ReadonlyArray<Citation>): string {
    if (!citations.length) return '';
    return `${citations.length} source${citations.length === 1 ? '' : 's'}`;
}
