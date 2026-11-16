/**
 * Curation rules for the platform's shared memory. Pure: no React, no network.
 *
 * The API's memory view does not carry an expiry date yet; `expiresAt` is read when a server sends it so the page can
 * show it without pretending it exists. The contract is in `packages/api-contracts/modules/orchestrator`.
 */

export const MEMORY_KINDS = ['fact', 'decision', 'convention', 'pitfall', 'howto'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_KIND_LABELS: Record<string, string> = {
    fact: 'Fact',
    decision: 'Decision',
    convention: 'Convention',
    pitfall: 'Pitfall',
    howto: 'How-to',
};

/** The fields the page reads. `expiresAt` is optional because the API view may not report it. */
export interface MemoryRecord {
    id: string;
    scope: string;
    kind: string;
    title: string;
    body: string;
    tags: string[];
    author: string;
    sourceJobId: string | null;
    pinned: boolean;
    uses: number;
    /** How many people voted the memory helpful / harmful. */
    helpful?: number;
    harmful?: number;
    /** Archived memories are kept but no longer offered to runs. */
    archived?: boolean;
    /** The Project note this memory was promoted into, if it was. */
    promotedDocId?: string | null;
    updatedAt: string;
    expiresAt?: string | null;
}

export type ScopeKind = 'global' | 'project' | 'repository';

export function memoryKindLabel(kind: string): string {
    return MEMORY_KIND_LABELS[kind] ?? kind;
}

/** `global`, `<platform>:<project>` or `repo:<platform>:<owner/name>`. */
export function scopeKindOf(scope: string): ScopeKind {
    if (scope === 'global') return 'global';
    return scope.startsWith('repo:') ? 'repository' : 'project';
}

export interface ScopeParts {
    kind: ScopeKind;
    /** The platform the project or repository belongs to; null for the organisation. */
    platform: string | null;
    /** The project or repository name; `global` for the organisation. */
    name: string;
}

export function scopeParts(scope: string): ScopeParts {
    if (scope === 'global') return { kind: 'global', platform: null, name: 'global' };
    const rest = scope.startsWith('repo:') ? scope.slice('repo:'.length) : scope;
    const at = rest.indexOf(':');
    return {
        kind: scopeKindOf(scope),
        platform: at > 0 ? rest.slice(0, at) : null,
        name: at > 0 ? rest.slice(at + 1) : rest,
    };
}

/** A scope as a person reads it: the organisation, a project, or a repository. */
export function scopeOptionLabel(scope: string): string {
    const parts = scopeParts(scope);
    if (parts.kind === 'global') return 'Organisation (every project)';
    if (parts.kind === 'repository') return `${parts.name} · repository`;
    return `${parts.name}${parts.platform ? ` · ${parts.platform}` : ''}`;
}

export function projectScopeOf(platform: string, project: string): string {
    return `${platform}:${project}`;
}

export function repositoryScopeOf(platform: string, repository: string): string {
    return `repo:${platform}:${repository}`;
}

/** Scopes a run of this project can draw from, widest first. */
export function memoryScopesForProject(platform: string, project: string): string[] {
    return ['global', projectScopeOf(platform, project), repositoryScopeOf(platform, project)];
}

const STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'into', 'when', 'what', 'how', 'why', 'are', 'was',
    'were', 'will', 'would', 'can', 'could', 'should', 'not', 'but', 'all', 'any', 'our', 'you', 'they', 'them',
    'its', 'have', 'has', 'had', 'use', 'using', 'used', 'does', 'did', 'there', 'here', 'than', 'then', 'also',
]);

/** Lowercase words worth matching: letters and digits, stopwords removed. */
export function searchTerms(text: string): string[] {
    const seen = new Set<string>();
    const terms: string[] = [];
    for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
        if (raw.length < 3 || STOPWORDS.has(raw) || seen.has(raw)) continue;
        seen.add(raw);
        terms.push(raw);
    }
    return terms;
}

/** The text a search reads. */
export function memoryText(memory: Pick<MemoryRecord, 'title' | 'body' | 'tags'>): string {
    return `${memory.title} ${memory.body} ${memory.tags.join(' ')}`;
}

/** Which of the query's words this memory contains. An empty list is a real answer, not a low score. */
export function matchedTerms(memory: Pick<MemoryRecord, 'title' | 'body' | 'tags'>, query: string): string[] {
    const haystack = new Set(searchTerms(memoryText(memory)));
    return searchTerms(query).filter((term) => haystack.has(term));
}

/** All words of the query must appear. Empty query matches everything. */
export function matchesQuery(memory: Pick<MemoryRecord, 'title' | 'body' | 'tags'>, query: string): boolean {
    const haystack = new Set(searchTerms(memoryText(memory)));
    return searchTerms(query).every((term) => haystack.has(term));
}

export type ExpiryFilter = '' | 'near' | 'expired';

export interface MemoryFilter {
    /** '' = every scope. */
    scope?: string;
    /** '' = every kind. */
    kind?: string;
    query?: string;
    expiry?: ExpiryFilter;
}

export type ExpiryState = 'none' | 'active' | 'near' | 'expired';
export const NEAR_EXPIRY_DAYS = 14;
const DAY_MS = 86_400_000;

/** How far a memory is from its expiry: none, active, within 14 days, or past. */
export function expiryOf(memory: Pick<MemoryRecord, 'expiresAt'>, now = Date.now()): { state: ExpiryState; days: number | null } {
    if (!memory.expiresAt) return { state: 'none', days: null };
    const at = new Date(memory.expiresAt).getTime();
    if (Number.isNaN(at)) return { state: 'none', days: null };
    if (at <= now) return { state: 'expired', days: Math.floor((now - at) / DAY_MS) };
    const days = Math.ceil((at - now) / DAY_MS);
    return { state: days <= NEAR_EXPIRY_DAYS ? 'near' : 'active', days };
}

export function expiryLabel(memory: Pick<MemoryRecord, 'expiresAt'>, now = Date.now()): string {
    const { state, days } = expiryOf(memory, now);
    if (state === 'none' || days === null) return 'No expiry';
    if (state === 'expired') return days <= 0 ? 'Expired today' : `Expired ${days} day${days === 1 ? '' : 's'} ago`;
    if (days <= 1) return 'Expires within a day';
    return `Expires in ${days} days`;
}

export function filterMemories<T extends MemoryRecord>(memories: readonly T[], filter: MemoryFilter, now = Date.now()): T[] {
    const query = filter.query?.trim() ?? '';
    return memories.filter((memory) => {
        if (filter.scope && memory.scope !== filter.scope) return false;
        if (filter.kind && memory.kind !== filter.kind) return false;
        if (query && !matchesQuery(memory, query)) return false;
        if (filter.expiry) {
            const { state } = expiryOf(memory, now);
            if (filter.expiry === 'expired' && state !== 'expired') return false;
            if (filter.expiry === 'near' && state !== 'near' && state !== 'expired') return false;
        }
        return true;
    });
}

export interface MergeDraft {
    scope: string;
    kind: string;
    title: string;
    body: string;
    tags: string[];
    pinned: boolean;
}

const TITLE_MAX = 120;
const BODY_MAX = 1500;
const TAGS_MAX = 6;

/** Cut at a word boundary when possible, then add an ellipsis. */
export function clipText(text: string, max: number): string {
    const trimmed = text.trim();
    if (trimmed.length <= max) return trimmed;
    const head = trimmed.slice(0, Math.max(0, max - 1));
    const at = head.lastIndexOf(' ');
    return `${(at > 0 ? head.slice(0, at) : head).trimEnd()}…`;
}

/**
 * Two memories can be merged only when they describe the same scope: merging a project convention into the
 * organisation's memory would silently widen it.
 */
export function canMerge(a: Pick<MemoryRecord, 'id' | 'scope'>, b: Pick<MemoryRecord, 'id' | 'scope'>): { ok: boolean; reason?: string } {
    if (a.id === b.id) return { ok: false, reason: 'Pick two different memories.' };
    if (a.scope !== b.scope) return { ok: false, reason: 'Merge memories only within one scope. Move one first if it belongs with the other.' };
    return { ok: true };
}

/**
 * The memory that replaces two duplicates. Bodies are kept in full (separated by a blank line) unless the result
 * would exceed the API limit; tags are united; the pin survives; the kind follows the longer body.
 */
export function mergeMemories(a: MemoryRecord, b: MemoryRecord): MergeDraft | null {
    if (!canMerge(a, b).ok) return null;
    const bodies: string[] = [];
    for (const body of [a.body.trim(), b.body.trim()]) {
        if (body && !bodies.includes(body)) bodies.push(body);
    }
    const tags = [...new Set([...a.tags, ...b.tags].map((tag) => tag.trim()).filter(Boolean))].slice(0, TAGS_MAX);
    return {
        scope: a.scope,
        kind: (b.body.trim().length > a.body.trim().length ? b.kind : a.kind) || 'fact',
        title: clipText(a.title.length >= b.title.length ? a.title : b.title, TITLE_MAX),
        body: clipText(bodies.join('\n\n'), BODY_MAX),
        tags,
        pinned: a.pinned || b.pinned,
    };
}

/** `user:seb` reads as a person; `agent` as a run. */
export function authorLabel(author: string): string {
    if (author === 'agent') return 'an agent';
    if (author.startsWith('user:')) return author.slice('user:'.length) || 'a person';
    return author;
}
