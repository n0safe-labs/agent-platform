/**
 * What an agent can DO besides editing files, as the platform validates it. The agent holds no credentials and talks to
 * nothing but its model, so every one of these is a small message the controller checks and then acts on: post a comment,
 * remember something for later runs, say which files it is about to change, tell the other agents something.
 *
 * Lenient where a model may get a detail wrong (a missing key, a long title: trimmed), strict where it matters (paths never
 * leave the repository, lengths are capped, nothing executable). Shared by the API, which validates what the agent sent, and
 * the dashboard, which shows it.
 */

const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;

// ---------------------------------------------------------------- comments
export const COMMENT_KINDS = ['progress', 'plan', 'finding', 'question', 'handoff', 'note'] as const;
export type CommentKind = (typeof COMMENT_KINDS)[number];
export const MAX_COMMENTS_PER_JOB = 5;

export interface AgentComment {
    /** The same key again edits the comment in place instead of adding another. */
    key: string;
    kind: CommentKind;
    title: string;
    body: string;
}

export function parseAgentComment(raw: unknown): AgentComment | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const body = clean(value.body, 4000);
    if (!body) return null;
    const kind = (COMMENT_KINDS as readonly string[]).includes(String(value.kind)) ? (value.kind as CommentKind) : 'note';
    const key = clean(value.key, 40).toLowerCase();
    return { key: KEY.test(key) ? key : kind, kind, title: clean(value.title, 120), body };
}

// ---------------------------------------------------------------- memory
export const MEMORY_KINDS = ['fact', 'decision', 'convention', 'pitfall', 'howto'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MAX_MEMORIES_PER_JOB = 5;

export interface MemoryNote {
    kind: MemoryKind;
    title: string;
    body: string;
    tags: string[];
    /** `project` is everything tracked under the same project; `repository` is the code repository alone. */
    scope: 'project' | 'repository';
}

export const cleanTags = (raw: unknown): string[] =>
    [...new Set((Array.isArray(raw) ? raw : []).map((tag) => clean(tag, 30).toLowerCase()).filter((tag) => /^[a-z0-9][a-z0-9._-]*$/.test(tag)))].slice(0, 6);

export function parseMemoryNote(raw: unknown): MemoryNote | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const title = clean(value.title, 120);
    const body = clean(value.body, 1500);
    if (!title || !body) return null;
    return {
        kind: (MEMORY_KINDS as readonly string[]).includes(String(value.kind)) ? (value.kind as MemoryKind) : 'fact',
        title,
        body,
        tags: cleanTags(value.tags),
        scope: value.scope === 'repository' ? 'repository' : 'project',
    };
}

// ---------------------------------------------------------------- claims
export const MAX_CLAIM_PATHS = 20;

export interface WorkClaim {
    /** Repository-relative files or folders the agent is about to change (`src/payments/`, `docs/api.md`). */
    paths: string[];
    intent: string;
}

/** A repository-relative path or folder: no `..`, no absolute path, no wildcards (a claim names real places). */
export function cleanClaimPath(raw: unknown): string | null {
    const value = clean(raw, 200).replace(/^\.\//, '').replace(/^\/+/, '');
    if (!value || /(^|\/)\.\.(\/|$)/.test(value) || /[\u0000-\u001f*?]/.test(value) || value.startsWith('.git/') || value === '.git') return null;
    return value;
}

export function parseWorkClaim(raw: unknown): WorkClaim | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const paths = [...new Set((Array.isArray(value.paths) ? value.paths : []).map(cleanClaimPath).filter((path): path is string => Boolean(path)))].slice(0, MAX_CLAIM_PATHS);
    if (!paths.length) return null;
    return { paths, intent: clean(value.intent, 300) };
}

// ---------------------------------------------------------------- messages
export const MESSAGE_KINDS = ['note', 'question', 'warning'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export const MAX_MESSAGES_PER_JOB = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AgentMessage {
    /** `all` reaches every agent working in the same project; a job id reaches that agent only. */
    to: 'all' | string;
    kind: MessageKind;
    body: string;
}

export function parseAgentMessage(raw: unknown): AgentMessage | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const body = clean(value.body, 1000);
    if (!body) return null;
    const to = typeof value.to === 'string' && UUID.test(value.to.trim()) ? value.to.trim().toLowerCase() : 'all';
    return { to, kind: (MESSAGE_KINDS as readonly string[]).includes(String(value.kind)) ? (value.kind as MessageKind) : 'note', body };
}

/** A note or question for the job that spawned this one; no address needed, the controller knows the parent. */
export interface ParentMessage {
    kind: MessageKind;
    body: string;
}

export function parseParentMessage(raw: unknown): ParentMessage | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const body = clean(value.body, 1000);
    if (!body) return null;
    return { kind: (MESSAGE_KINDS as readonly string[]).includes(String(value.kind)) ? (value.kind as MessageKind) : 'note', body };
}

// ---------------------------------------------------------------- environments
export const MAX_ENVIRONMENTS_PER_JOB = 5;
export const MAX_ENVIRONMENT_REQUESTS_PER_JOB = 2;
/** Suggested kinds; any short label is accepted (`qa-eu`, `customer-demo`). */
export const ENVIRONMENT_NOTE_KINDS = ['production', 'staging', 'preview', 'local', 'other'] as const;

/** An environment an agent found or confirmed while testing. It is stored as `proposed`: a person decides whether to trust it. */
export interface EnvironmentNote {
    name: string;
    /** Any label matching `^[a-z0-9][a-z0-9._-]{0,39}$`; `other` when missing or malformed. */
    kind: string;
    baseUrl: string;
    apiUrl: string | null;
    notes: string;
    /** The agent reached it successfully just now. */
    verified: boolean;
}

/** http(s) address with no credentials, query or fragment (no URL class here: this package builds without DOM or Node types). */
const plainUrl = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    const match = /^(https?):\/\/([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])(:\d{1,5})?((?:\/[^\s?#@]*)?)$/.exec(text);
    if (!match) return null;
    const path = match[4] && match[4] !== '/' ? match[4].replace(/\/$/, '') : '';
    return `${match[1].toLowerCase()}://${match[2].toLowerCase()}${match[3] ?? ''}${path}`;
};

export function parseEnvironmentNote(raw: unknown): EnvironmentNote | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const name = clean(value.name, 40).toLowerCase();
    const baseUrl = plainUrl(value.baseUrl ?? value.base_url);
    if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(name) || !baseUrl) return null;
    return {
        name,
        kind: typeof value.kind === 'string' && /^[a-z0-9][a-z0-9._-]{0,39}$/.test(value.kind.trim().toLowerCase()) ? value.kind.trim().toLowerCase() : 'other',
        baseUrl,
        apiUrl: plainUrl(value.apiUrl ?? value.api_url),
        notes: clean(value.notes, 600),
        verified: value.verified === true,
    };
}

/** "I need an environment like this to test properly." A person answers by registering one, or declines. */
export interface EnvironmentRequestNote {
    need: string;
    reason: string;
}

export function parseEnvironmentRequest(raw: unknown): EnvironmentRequestNote | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const need = clean(value.need, 300);
    return need ? { need, reason: clean(value.reason, 300) } : null;
}
