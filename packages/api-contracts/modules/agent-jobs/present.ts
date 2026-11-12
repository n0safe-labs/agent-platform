/**
 * What an agent can SHOW in the session besides its words: a titled card with a tone, text, key facts, progress, links, a
 * table, a checklist and (sandboxed) HTML. Shared by the API (which validates what the agent sent) and the dashboard
 * (which renders it). Lenient on purpose: a model that gets a detail wrong still gets its card, trimmed to what is valid.
 */
export const PRESENT_TONES = ['info', 'success', 'warning', 'danger'] as const;
export type PresentTone = (typeof PRESENT_TONES)[number];

export interface PresentCard {
    /** A later card with the same key replaces this one in the session (a plan that is updated as work goes). */
    key?: string;
    title: string;
    tone: PresentTone;
    /** Markdown. */
    body?: string;
    facts?: { label: string; value: string }[];
    progress?: { done: number; total: number; label?: string };
    /** Only http(s) links. */
    links?: { label: string; url: string }[];
    table?: { columns: string[]; rows: string[][] };
    checklist?: { text: string; done: boolean; /** The step being worked on now. */ active?: boolean }[];
    /** One self-contained HTML document, rendered in a sandbox with scripts only. */
    html?: string;
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');

const safeUrl = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    // No URL global in this package (no DOM or Node types): only http(s) with a host and no whitespace or control characters.
    const url = value.trim();
    return url.length <= 2000 && /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(url) && !/[\u0000-\u001f]/.test(url) ? url : null;
};

/** Validates what the agent sent. Returns null when there is nothing worth showing. */
export function parsePresentCard(raw: unknown): PresentCard | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const title = text(value.title, 200);
    const card: PresentCard = { title, tone: (PRESENT_TONES as readonly string[]).includes(String(value.tone)) ? (value.tone as PresentTone) : 'info' };
    const key = text(value.key, 40);
    if (/^[A-Za-z0-9_.-]+$/.test(key)) card.key = key;
    const body = text(value.body, 6000);
    if (body) card.body = body;
    if (Array.isArray(value.facts)) {
        const facts = value.facts
            .map((fact) => (fact && typeof fact === 'object' ? { label: text((fact as Record<string, unknown>).label, 80), value: text((fact as Record<string, unknown>).value, 300) } : null))
            .filter((fact): fact is { label: string; value: string } => Boolean(fact?.label && fact.value))
            .slice(0, 20);
        if (facts.length) card.facts = facts;
    }
    const progress = value.progress as Record<string, unknown> | undefined;
    if (progress && typeof progress === 'object') {
        const total = Number(progress.total);
        const done = Number(progress.done);
        if (Number.isFinite(total) && Number.isFinite(done) && total > 0) {
            card.progress = { done: Math.max(0, Math.min(total, Math.floor(done))), total: Math.floor(total), ...(text(progress.label, 120) ? { label: text(progress.label, 120) } : {}) };
        }
    }
    if (Array.isArray(value.links)) {
        const links = value.links
            .map((link) => {
                const record = link as Record<string, unknown> | null;
                const url = safeUrl(record?.url);
                return url ? { label: text(record?.label, 120) || url, url } : null;
            })
            .filter((link): link is { label: string; url: string } => Boolean(link))
            .slice(0, 10);
        if (links.length) card.links = links;
    }
    const table = value.table as Record<string, unknown> | undefined;
    if (table && Array.isArray(table.columns) && Array.isArray(table.rows)) {
        const columns = table.columns.map((column) => text(column, 80)).filter(Boolean).slice(0, 8);
        const rows = table.rows
            .filter(Array.isArray)
            .map((row) => (row as unknown[]).slice(0, columns.length).map((cell) => text(cell, 300)))
            .slice(0, 50);
        if (columns.length && rows.length) card.table = { columns, rows };
    }
    if (Array.isArray(value.checklist)) {
        const checklist = value.checklist
            .map((item) => {
                if (typeof item === 'string') return { text: text(item, 300), done: false };
                const record = item as Record<string, unknown> | null;
                return { text: text(record?.text, 300), done: record?.done === true, ...(record?.active === true && record?.done !== true ? { active: true } : {}) };
            })
            .filter((item) => item.text)
            .slice(0, 40);
        if (checklist.length) card.checklist = checklist;
    }
    const html = typeof value.html === 'string' ? value.html.slice(0, 60_000) : '';
    if (html.trim()) card.html = html;
    // Nothing to show: no card.
    return card.title || card.body || card.facts || card.progress || card.links || card.table || card.checklist || card.html ? card : null;
}
