/** Rules for what an agent may write into knowledge. Pure: the service applies the plan. */

export const PROJECT_NOTES_NAME = 'Project notes';
export const TEAM_KNOWLEDGE_NAME = 'Team knowledge';
export const MAX_AGENT_WRITES_PER_JOB = 10;
export const MAX_NOTE_BODY = 20_000;
export const MAX_NOTE_TITLE = 120;
/** A page never grows beyond this through agent appends. */
export const MAX_NOTE_PAGE = 100_000;

export type WriteMode = 'create' | 'append' | 'replace';
export const WRITE_MODES: readonly WriteMode[] = ['create', 'append', 'replace'];

export const agentAuthor = (jobId: string): string => `agent:${jobId}`;
export const isAgentAuthor = (author: string | null | undefined): boolean => typeof author === 'string' && author.startsWith('agent:');
/** What a page a person wrote through the dashboard records as its author. */
export const PERSON_AUTHOR = 'user';

export interface ExistingPage {
    title: string;
    body: string;
    author: string | null;
}

export type WritePlan = { ok: true; title: string; body: string; author: string; asNote: boolean } | { ok: false; reason: string };

/**
 * What a write becomes. An agent may create pages, and replace or append to pages it authored itself (this job).
 * Appending to any other page (a person's, an older run's, legacy) is allowed only as a clearly separated "Agent note"
 * section that leaves the original text untouched; replacing such a page is refused.
 * A person (`author` given, e.g. {@link PERSON_AUTHOR}) owns the project's notes: they may edit any page of it.
 */
export function planWrite(input: { mode: WriteMode; jobId: string; author?: string; title?: string; body: string; existing: ExistingPage | null; now?: Date }): WritePlan {
    const body = input.body.trim();
    const title = (input.title ?? '').trim().replace(/\s+/g, ' ');
    if (!body) return { ok: false, reason: 'body is required' };
    if (body.length > MAX_NOTE_BODY) return { ok: false, reason: `body is longer than ${MAX_NOTE_BODY} characters` };
    if (title.length > MAX_NOTE_TITLE) return { ok: false, reason: `title is longer than ${MAX_NOTE_TITLE} characters` };
    const author = input.author?.trim() || agentAuthor(input.jobId);
    const { existing } = input;
    if (input.mode === 'create') {
        if (!title) return { ok: false, reason: 'title is required to create a page' };
        if (existing) return { ok: false, reason: `a page titled "${existing.title}" already exists: use mode append (or replace, if you wrote it) with page set to its title` };
        return { ok: true, title, body, author, asNote: false };
    }
    if (!existing) return { ok: false, reason: 'that page does not exist: use mode create, or check the page name with knowledge_list' };
    const mine = !isAgentAuthor(author) || existing.author === author;
    if (input.mode === 'replace') {
        if (!mine) return { ok: false, reason: 'you can only replace pages you wrote yourself in this job: use mode append to add an "Agent note" section, or create a new page' };
        return { ok: true, title: title || existing.title, body, author, asNote: false };
    }
    const stamp = (input.now ?? new Date()).toISOString().slice(0, 10);
    const addition = mine ? `\n\n${body}` : `\n\n---\n**Agent note** (job ${input.jobId.slice(0, 8)}, ${stamp})\n\n${body}`;
    const merged = `${existing.body.replace(/\s+$/, '')}${addition}`;
    if (merged.length > MAX_NOTE_PAGE) return { ok: false, reason: `the page would be longer than ${MAX_NOTE_PAGE} characters: create a new page instead` };
    return { ok: true, title: existing.title, body: merged, author, asNote: !mine };
}
