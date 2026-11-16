import type { AssistantCard } from '@agent-platform/api-contracts';
import { summarizeTool } from './assistant-helpers';

/**
 * Pure parts of the conversation features: follow-up suggestions at the end of a reply, the auto-title, and the markdown export.
 * Nothing here reads a database or the network.
 */

// ------------------------------------------------------------- suggestions

export const MAX_SUGGESTIONS = 3;
export const MAX_SUGGESTION_CHARS = 60;

const FENCE = /(?:^|\n)[ \t]*```suggestions[ \t]*\n([\s\S]*?)\n?[ \t]*```[ \t]*$/;

/**
 * A reply may end with a ```suggestions fenced block holding a JSON array of short follow-ups. The block is always removed from
 * the text; the suggestions are the first three usable strings (trimmed, at most 60 characters, no duplicates).
 */
export function extractSuggestions(text: string): { text: string; suggestions: string[] } {
    const trimmed = text.trimEnd();
    const match = FENCE.exec(trimmed);
    if (!match) return { text, suggestions: [] };
    const body = trimmed.slice(0, match.index).trimEnd();
    let parsed: unknown;
    try {
        parsed = JSON.parse(match[1]!);
    } catch {
        return { text: body, suggestions: [] };
    }
    const seen = new Set<string>();
    const suggestions: string[] = [];
    if (Array.isArray(parsed)) {
        for (const item of parsed) {
            if (typeof item !== 'string') continue;
            const clean = item.replace(/\s+/g, ' ').trim();
            if (!clean) continue;
            const short = clean.length > MAX_SUGGESTION_CHARS ? `${clean.slice(0, MAX_SUGGESTION_CHARS - 1).trimEnd()}…` : clean;
            if (seen.has(short.toLowerCase())) continue;
            seen.add(short.toLowerCase());
            suggestions.push(short);
            if (suggestions.length === MAX_SUGGESTIONS) break;
        }
    }
    return { text: body, suggestions };
}

// ------------------------------------------------------------------- title

export const placeholderTitle = (firstUserText: string): string => firstUserText.trim().slice(0, 60);

/** A model's title as a conversation title: 3 to 7 words, no quotes or closing punctuation; null when it is unusable. */
export function cleanTitle(raw: string): string | null {
    const line = raw.split('\n').map((part) => part.trim()).find(Boolean) ?? '';
    const stripped = line
        .replace(/^(?:title|titre)\s*[:\-]\s*/i, '')
        .replace(/^["'“”‘’`*#\s]+|["'“”‘’`*\s]+$/g, '')
        .replace(/[.!?:;,…]+$/, '')
        .trim();
    const words = stripped.split(/\s+/).filter(Boolean);
    if (words.length < 2) return null;
    const title = words.slice(0, 7).join(' ');
    return title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title;
}

export const TITLE_SYSTEM_PROMPT = 'You name conversations. Reply with a title of 3 to 7 words that says what the conversation is about, in the language of the conversation. No quotes, no final punctuation, nothing else.';

// ------------------------------------------------------------------ export

export function slugify(text: string): string {
    const slug = text
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 50)
        .replace(/-+$/g, '');
    return slug || 'conversation';
}

const date = (value: Date | string): string => new Date(value).toISOString().slice(0, 10);

export function exportFilename(title: string, at: Date | string): string {
    return `${slugify(title)}-${date(at)}.md`;
}

const when = (value: string): string => (value ? value.slice(0, 10) : '');
const list = (items: string[], max = 10): string => items.slice(0, max).join('; ') + (items.length > max ? `; and ${items.length - max} more` : '');

/** A card as one readable line or two (“Pull requests of X: #12 title…”). */
export function cardText(card: AssistantCard): string {
    switch (card.type) {
        case 'projects': return card.items.length ? `Projects${card.query ? ` matching “${card.query}”` : ''}: ${list(card.items.map((i) => i.label))}` : `No project matches “${card.query}”.`;
        case 'environments': return card.items.length ? `Environments: ${list(card.items.map((e) => `${e.name} (${e.kind}, ${e.status})`))}` : 'No environment.';
        case 'job': return `Job “${card.job.title}” (${card.job.state}): ${card.job.href}`;
        case 'jobs': return card.items.length ? `Jobs: ${list(card.items.map((j) => `${j.title} (${j.state})`))}` : 'No jobs.';
        case 'knowledge': return card.hits.length ? `Knowledge${card.query ? ` for “${card.query}”` : ''}: ${list(card.hits.map((h) => `${h.title} (${h.source})`))}` : 'Nothing found in the knowledge bases.';
        case 'saved': return `Saved ${card.what}: ${card.title}. ${card.detail}`.trim();
        case 'refused': return `Refused: ${card.reason}`;
        case 'job_draft': return `Job draft “${card.title}” in ${card.repository} (${card.harness}, ${card.status}).`;
        case 'pull_requests': return card.items.length ? `Pull requests of ${card.repository}: ${list(card.items.map((p) => `#${p.number} ${p.title} (${p.state}, ${p.author})`))}` : `No pull requests in ${card.repository}.`;
        case 'pull_request': return `Pull request #${card.item.number} of ${card.repository}: ${card.item.title} (${card.item.state}, ${card.item.author}, ${card.item.headRef} into ${card.item.baseRef})`;
        case 'commits': return card.items.length ? `Commits of ${card.repository} at ${card.ref}: ${list(card.items.map((c) => `${c.sha.slice(0, 7)} ${c.message}`))}` : `No commits in ${card.repository}.`;
        case 'releases': return card.items.length ? `Releases of ${card.repository}: ${list(card.items.map((r) => `${r.tag}${r.prerelease ? ' (pre-release)' : ''} ${when(r.date)}`.trim()))}` : `No releases in ${card.repository}.`;
        case 'checks': return `Checks of ${card.repository} at ${card.ref}: ${card.state}${card.items.length ? ` (${list(card.items.map((c) => `${c.name} ${c.status}`))})` : ''}`;
        case 'inbox': return card.items.length ? `Waiting: ${list(card.items.map((i) => `${i.title} (${i.detail})`))}` : 'Nothing is waiting.';
        case 'stats': return `${card.title}: ${list(card.items.map((i) => `${i.label} ${i.value}`), 20)}`;
        case 'proposal': return `Proposal “${card.title}” (${card.status}${card.jobId ? `, job ${card.jobId}` : ''}${card.error ? `, ${card.error}` : ''}): ${card.summary}`;
    }
}

export interface ExportRow {
    role: string;
    content: string;
    toolName: string | null;
    tool: { label: string; status: string; card: AssistantCard | null; error: string | null } | null;
    createdAt: Date | string;
}

/** A readable transcript: user and assistant turns, tool steps as short bullets (with their card as text), a header. */
export function buildMarkdown(input: { title: string; createdAt: Date | string; rows: ExportRow[] }): string {
    const out: string[] = [`# ${input.title}`, '', `_${date(input.createdAt)}_`, ''];
    let steps = false;
    for (const row of input.rows) {
        if (row.role === 'tool') {
            const label = row.tool?.label ?? summarizeTool(row.content) ?? row.toolName ?? 'tool';
            const mark = row.tool?.status === 'error' ? ' (failed)' : '';
            out.push(`- ${label}${mark}${row.tool?.error ? `: ${row.tool.error}` : ''}`);
            if (row.tool?.card) out.push(`  - ${cardText(row.tool.card)}`);
            steps = true;
            continue;
        }
        if (row.role === 'assistant' && !row.content.trim()) continue;
        if (steps) out.push('');
        steps = false;
        out.push(row.role === 'user' ? '## You' : '## Assistant', '', row.content.trim(), '');
    }
    return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
