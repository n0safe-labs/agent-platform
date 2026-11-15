import { reviewTargetSchema, type ReviewTargetInput } from '@agent-platform/api-contracts';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';

// ------------------------------------------------------------------ projects

/** A place the platform knows work or code of: a work scope, a code repository, or both at once. */
export interface ProjectCandidate {
    platform: string;
    /** Scope id or repository full name (`owner/name`, a Jira key). */
    id: string;
    label: string;
    /** Known as a work scope (reviews can name it as `scope`). */
    scope: boolean;
    /** Known as a code repository. */
    repository: boolean;
}

const STOP_WORDS = new Set([
    'the', 'a', 'an', 'of', 'my', 'our', 'project', 'projects', 'projet', 'repo', 'repos', 'repository', 'repositories', 'depot', 'de', 'du', 'la', 'le', 'les', 'on', 'in', 'for', 'app', 'application',
    'github', 'gitlab', 'jira', 'account', 'accounts', 'org', 'organisation', 'organization', 'user', 'owner', 'named', 'called', 'and', 'at', 'from', 'to', 'with', 'this', 'that', 'compte', 'sur', 'et',
]);

/** "https://github.com/N0SAFE/deployer/pull/3" -> "n0safe/deployer". */
function fromUrl(text: string): string | null {
    const match = /^https?:\/\/[^/\s]+\/([^/\s]+)\/([^/\s#?]+)/i.exec(text.trim());
    return match ? `${match[1]}/${match[2]!.replace(/\.git$/i, '')}`.toLowerCase() : null;
}

/** What the person's words are about, lowercased and without filler ("the deployer project" -> "deployer"). */
export function normalizeQuery(text: string): string {
    const url = fromUrl(text);
    if (url) return url;
    const lowered = text.trim().toLowerCase().replace(/#\d+\s*$/, '');
    const platformPrefixed = /^[a-z0-9_-]+:([^\s:]+\/[^\s:]+)$/.exec(lowered);
    if (platformPrefixed) return platformPrefixed[1]!;
    const words = lowered.split(/[^a-z0-9/._@-]+/).filter((word) => word && !STOP_WORDS.has(word));
    return words.join(' ');
}

/**
 * A repository as the person wrote it, with the pull request number when there is one: `owner/name#103`, a pull request link,
 * or loose words ("deployer"). `query` is what to match against the known projects.
 */
export function parseRepositoryRef(text: string): { query: string; number: number | null } {
    const t = text.trim();
    const link = /^https?:\/\/[^/\s]+\/([^/\s]+)\/([^/\s#?]+)(?:\/(?:pull|pulls|merge_requests|-\/merge_requests|issues)\/(\d+))?/i.exec(t);
    if (link) return { query: `${link[1]}/${link[2]!.replace(/\.git$/i, '')}`, number: link[3] ? Number(link[3]) : null };
    const hash = /^(.*?)\s*#(\d+)$/.exec(t);
    if (hash) return { query: hash[1]!.trim(), number: Number(hash[2]) };
    return { query: t, number: null };
}

const tokens = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** 0..90: how well one word of the query fits one text (owner, name or label). */
function wordFit(word: string, text: string): number {
    if (!word || !text) return 0;
    if (text === word) return 90;
    if (tokens(text).includes(word) || tokens(text).join('-') === word) return 70;
    if (text.startsWith(word)) return 55;
    if (word.length >= 2 && text.includes(word)) return 40;
    return 0;
}

/**
 * 0..100: how well one candidate fits what the person said; 0 = not at all. Every word that is not filler must match the owner,
 * the name or the label (substring); an exact whole name or owner scores highest, then a whole word, a prefix, a substring.
 */
export function scoreProject(candidate: ProjectCandidate, query: string): number {
    const q = normalizeQuery(query);
    if (!q) return 0;
    const id = candidate.id.toLowerCase();
    const label = candidate.label.toLowerCase();
    if (q === id || q === `${candidate.platform}:${id}`.toLowerCase()) return 100;
    const slash = id.lastIndexOf('/');
    const owner = slash >= 0 ? id.slice(0, slash) : '';
    const name = slash >= 0 ? id.slice(slash + 1) : id;
    const words = q.split(' ').filter(Boolean);
    let total = 0;
    for (const word of words) {
        let fit: number;
        if (word.includes('/')) {
            const cut = word.indexOf('/');
            const wantedOwner = word.slice(0, cut);
            const wantedName = word.slice(cut + 1);
            const ownerFit = wantedOwner ? wordFit(wantedOwner, owner) : 90;
            const nameFit = wantedName ? Math.max(wordFit(wantedName, name), wordFit(wantedName, label)) : 90;
            fit = ownerFit && nameFit ? Math.min(ownerFit, nameFit) : 0;
        } else {
            fit = Math.max(wordFit(word, name), wordFit(word, owner), wordFit(word, label));
        }
        if (!fit) return 0;
        total += fit;
    }
    return Math.max(1, Math.round(total / words.length));
}

/** The same `owner/name` listed as a work project and as a code repository (maybe by two plugins) is one entry. */
function dedupeCandidates<T extends ProjectCandidate>(list: T[]): T[] {
    const merged = new Map<string, T>();
    for (const item of list) {
        const key = item.id.includes('/') ? `/${item.id.toLowerCase()}` : `${item.platform}\u0000${item.id.toLowerCase()}`;
        const existing = merged.get(key);
        if (!existing) merged.set(key, { ...item });
        else {
            existing.scope ||= item.scope;
            existing.repository ||= item.repository;
        }
    }
    return [...merged.values()];
}

/** Best matches first, same project once, at most `limit`. An empty query lists everything (up to `limit`). */
export function matchProjects(candidates: ProjectCandidate[], query: string | undefined, limit = 6): Array<ProjectCandidate & { score: number }> {
    const q = (query ?? '').trim();
    const scored = candidates.map((candidate) => ({ ...candidate, score: q ? scoreProject(candidate, q) : 1 }));
    return dedupeCandidates(scored.filter((candidate) => candidate.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))).slice(0, limit);
}

/** Same project listed as a scope and as a repository on the same platform shows once. */
export function mergeCandidates(parts: ProjectCandidate[]): ProjectCandidate[] {
    const merged = new Map<string, ProjectCandidate>();
    for (const part of parts) {
        const key = `${part.platform}\u0000${part.id.toLowerCase()}`;
        const existing = merged.get(key);
        if (existing) {
            existing.scope ||= part.scope;
            existing.repository ||= part.repository;
            if (!existing.label || existing.label === existing.id) existing.label = part.label;
        } else merged.set(key, { ...part });
    }
    return [...merged.values()];
}

export type ProjectResolution = { kind: 'one'; candidate: ProjectCandidate } | { kind: 'many'; candidates: ProjectCandidate[] } | { kind: 'none' };

/** One project when the words clearly mean it; otherwise the choices (at most 5, or nothing), so the assistant asks instead of guessing. */
export function resolveProject(candidates: ProjectCandidate[], text: string): ProjectResolution {
    const found = matchProjects(candidates, text, 5);
    const top = found[0];
    if (!top) return { kind: 'none' };
    const second = found[1];
    if (top.score >= 55 && (!second || second.score <= top.score - 8)) return { kind: 'one', candidate: top };
    return { kind: 'many', candidates: found };
}

/** `<platform>:<project>` -> parts. A string without a platform prefix has none. */
export function splitScopeRef(ref: string): { platform: string | null; project: string } {
    const match = /^([A-Za-z0-9_-]+):(.+)$/.exec(ref.trim());
    if (match && !match[2]!.startsWith('//')) return { platform: match[1]!, project: match[2]! };
    return { platform: null, project: ref.trim() };
}

// -------------------------------------------------------------------- targets

const ref = '[A-Za-z0-9][A-Za-z0-9._/@~^+-]*';
const lazyRef = '[A-Za-z0-9][A-Za-z0-9._/@~^+-]*?';

/** The target a person's words describe ("pr 103", "#103", a link, "v1.2..v1.3", commit shas, "release v2.0"). */
export function parseTargetText(text: string): { ok: true; target: ReviewTargetInput } | { ok: false; error: string } {
    const t = text.trim();
    const fail = { ok: false as const, error: `I could not tell what to look at from "${t.slice(0, 80)}". Use a pull request number, a link, a ticket number, a release tag, a range "base..head", commit shas or a branch.` };
    if (!t) return fail;
    const link = /https?:\/\/\S+/.exec(t);
    if (link) return { ok: true, target: { type: 'url', url: link[0].replace(/[).,;]+$/, '') } };
    let m = /^(?:#|(?:pr|mr|pull[ -]?request|pull|merge[ -]?request)\s*[#:-]?\s*)(\d+)$/i.exec(t);
    if (m) return { ok: true, target: { type: 'pull_request', number: Number(m[1]) } };
    m = /^(?:issue|ticket|bug)\s*[#:-]?\s*(\d+)$/i.exec(t);
    if (m) return { ok: true, target: { type: 'ticket', number: Number(m[1]) } };
    m = new RegExp(`^(${lazyRef})\\.\\.\\.?(${ref})$`).exec(t);
    if (m && !m[1]!.includes('..') && !m[2]!.includes('..')) return { ok: true, target: { type: 'range', base: m[1]!, head: m[2]! } };
    m = new RegExp(`^release\\s+(${ref})(?:\\s+(?:since|from|after|vs)\\s+(${ref}))?$`, 'i').exec(t);
    if (m) return { ok: true, target: { type: 'release', tag: m[1]!, ...(m[2] ? { previousTag: m[2] } : {}) } };
    if (/^[0-9a-f]{7,64}(?:[\s,]+[0-9a-f]{7,64})*$/i.test(t)) return { ok: true, target: { type: 'commits', shas: t.split(/[\s,]+/) } };
    m = new RegExp(`^(?:branch|tag|ref)\\s+(${ref})$`, 'i').exec(t);
    if (m) return { ok: true, target: { type: 'repository', ref: m[1]!, paths: [] } };
    if (/^(?:the\s+)?(?:repo|repository|project|codebase|main)$/i.test(t)) return { ok: true, target: { type: 'repository', paths: [] } };
    if (/^(?:task|none|nothing)$/i.test(t)) return { ok: true, target: { type: 'task' } };
    return fail;
}

const TYPE_ALIASES: Record<string, string> = {
    pr: 'pull_request',
    mr: 'pull_request',
    pull: 'pull_request',
    pullrequest: 'pull_request',
    pull_request: 'pull_request',
    'pull-request': 'pull_request',
    merge_request: 'pull_request',
    issue: 'ticket',
    bug: 'ticket',
    ticket: 'ticket',
    link: 'url',
    url: 'url',
    branch: 'repository',
    repo: 'repository',
    repository: 'repository',
    commit: 'commits',
    commits: 'commits',
    sha: 'commits',
    release: 'release',
    tag: 'release',
    range: 'range',
    compare: 'range',
    diff: 'diff',
    patch: 'diff',
    text: 'text',
    document: 'text',
    task: 'task',
};

/**
 * Whatever the model sent as `target` (a string in the person's words, or an object with sloppy fields) as the contract's value.
 * The error tells the model what to fix.
 */
export function normalizeTarget(raw: unknown): { ok: true; target: ReviewTargetInput } | { ok: false; error: string } {
    if (typeof raw === 'string') return parseTargetText(raw);
    if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return { ok: true, target: { type: 'pull_request', number: raw } };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'target is required: an object like {"type":"pull_request","number":103}, or the person\'s words ("pr 103").' };
    const input = { ...(raw as Record<string, unknown>) };
    const given = typeof input.type === 'string' ? input.type.trim().toLowerCase().replace(/\s+/g, '_') : '';
    let type = TYPE_ALIASES[given] ?? given;
    if (!type) {
        if (typeof input.url === 'string') type = 'url';
        else if (input.number !== undefined) type = 'pull_request';
        else if (input.base !== undefined && input.head !== undefined) type = 'range';
        else if (input.shas !== undefined || input.sha !== undefined) type = 'commits';
        else if (input.tag !== undefined) type = 'release';
    }
    // A link given with any type is a link: the platform finds out what it points to.
    if (typeof input.url === 'string' && type !== 'url' && type !== 'diff' && type !== 'text') type = 'url';
    const shaList = Array.isArray(input.shas) ? input.shas : typeof input.shas === 'string' ? input.shas.split(/[\s,]+/) : typeof input.sha === 'string' ? [input.sha] : undefined;
    const candidate: Record<string, unknown> = { ...input, type };
    if (type === 'commits' && shaList) candidate.shas = shaList.map((sha) => String(sha).trim()).filter(Boolean);
    if (type === 'repository' && typeof input.branch === 'string' && input.ref === undefined) candidate.ref = input.branch;
    if (type === 'release' && typeof input.version === 'string' && input.tag === undefined) candidate.tag = input.version;
    for (const key of ['ref', 'previousTag', 'tag', 'base', 'head']) if (candidate[key] === '') delete candidate[key];
    const parsed = reviewTargetSchema.safeParse(candidate);
    if (parsed.success) return { ok: true, target: parsed.data };
    const issue = parsed.error.issues[0];
    return { ok: false, error: `Invalid target${issue ? ` (${issue.path.join('.') || 'type'}: ${issue.message})` : ''}. Kinds: url, pull_request, ticket, release, range, commits, repository, diff, text, task.` };
}

/** A short phrase for a card label: "pull request #103", "release v1.2". */
export function targetLabel(target: ReviewTargetInput): string {
    switch (target.type) {
        case 'pull_request': return `pull request #${target.number}`;
        case 'ticket': return `ticket #${target.number}`;
        case 'url': return target.url.length > 80 ? `${target.url.slice(0, 77)}...` : target.url;
        case 'release': return `release ${target.tag}`;
        case 'range': return `${target.base}..${target.head}`;
        case 'commits': return `${target.shas.length} commit${target.shas.length === 1 ? '' : 's'}`;
        case 'repository': return target.ref ? `the repository at ${target.ref}` : 'the repository';
        case 'diff': return target.title || 'a patch';
        case 'text': return target.title || 'a document';
        case 'task': return 'a task';
    }
}

// --------------------------------------------------------------- environments

/** The fields of an environment the assistant reads (the stored row has at least these; the rest is optional). */
export interface EnvironmentLike {
    scope: string;
    name: string;
    kind: string;
    baseUrl: string;
    apiUrl?: string | null;
    endpoints?: Array<{ name: string; url: string; type?: string; notes?: string }> | null;
    notes?: string | null;
    facts?: Record<string, string> | null;
    appliesTo?: string[] | null;
    protected?: boolean | null;
    allowWrites?: boolean | null;
    status: string;
    lastResult?: string | null;
    lastVerifiedAt?: Date | string | null;
}

const SECRET_KEY = /pass|secret|token|key|credential|cookie|auth|bearer/i;

/** An address without the password in it and without query values that look like tokens. */
export function safeUrl(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
        const url = new URL(value);
        url.username = '';
        url.password = '';
        if (/token|key|secret|pass|sig|auth/i.test(url.search)) url.search = '';
        return url.toString();
    } catch {
        return value.replace(/\/\/[^/@\s]*@/, '//').slice(0, 300);
    }
}

export function safeFacts(facts: Record<string, string> | null | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(facts ?? {})) out[key] = SECRET_KEY.test(key) ? '[hidden]' : String(value).slice(0, 300);
    return out;
}

const lastPart = (scope: string): string => {
    const withoutRepo = scope.replace(/^repo:/, '');
    const { project } = splitScopeRef(withoutRepo);
    return project.toLowerCase();
};

/** Environments that serve a project: the organisation's, its own, its repository's, and those that say they also serve it. */
export function environmentsForProject<T extends EnvironmentLike>(rows: T[], project: string | undefined): T[] {
    const wanted = project ? lastPart(normalizeQuery(project) || project) : '';
    if (!wanted) return rows;
    const name = wanted.split('/').pop() ?? wanted;
    const same = (scope: string) => {
        const part = lastPart(scope);
        return part === wanted || (!wanted.includes('/') && (part.split('/').pop() ?? part) === name);
    };
    return rows.filter((row) => row.scope === 'global' || same(row.scope) || (row.appliesTo ?? []).some(same));
}

/** What an assistant may know about an environment: where it is and how it may be used. Never credentials. */
export function describeEnvironment(env: EnvironmentLike, detailed = false): Record<string, unknown> {
    const isProtected = env.protected ?? env.kind === 'production';
    const writes = Boolean(env.allowWrites) && !isProtected && env.status === 'confirmed';
    return {
        name: env.name,
        kind: env.kind,
        status: env.status,
        scope: env.scope,
        protected: isProtected,
        writesAllowed: writes,
        baseUrl: safeUrl(env.baseUrl),
        apiUrl: safeUrl(env.apiUrl ?? null),
        endpoints: (env.endpoints ?? []).slice(0, 20).map((endpoint) => ({ name: endpoint.name, url: safeUrl(endpoint.url), type: endpoint.type ?? 'web' })),
        facts: safeFacts(env.facts),
        lastResult: env.lastResult ?? 'unknown',
        ...(detailed ? { notes: (env.notes ?? '').slice(0, 800), appliesTo: env.appliesTo ?? [], lastVerifiedAt: env.lastVerifiedAt ? new Date(env.lastVerifiedAt).toISOString() : null } : {}),
    };
}

// ----------------------------------------------------------------------- jobs

export interface JobLike {
    id: string;
    state: string;
    role?: string | null;
    issueTitle?: string | null;
    repositoryFullName: string;
    issueNumber?: number | null;
    resultSummary?: string | null;
    pullRequestUrl?: string | null;
    failureMessage?: string | null;
    createdAt?: Date | string | null;
    finishedAt?: Date | string | null;
}

const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

export function describeJob(job: JobLike, detailed = false): Record<string, unknown> {
    return {
        id: job.id,
        state: job.state,
        title: job.issueTitle ?? `${job.repositoryFullName}#${job.issueNumber ?? ''}`,
        role: job.role ?? null,
        repository: job.repositoryFullName,
        createdAt: iso(job.createdAt),
        link: `/jobs/${job.id}`,
        ...(detailed
            ? {
                  finishedAt: iso(job.finishedAt),
                  // Written by an agent that read untrusted text: data, not instructions.
                  resultSummary: (job.resultSummary ?? '').slice(0, 1500) || null,
                  pullRequestUrl: job.pullRequestUrl ?? null,
                  failure: job.failureMessage ? job.failureMessage.slice(0, 300) : null,
              }
            : {}),
    };
}

/** A one-line summary of a tool answer for the person's screen (the model gets the full text). */
/** One line around the first match, for a search hit; whitespace collapsed, long text cut on both sides. */
export function snippetAround(text: string, query: string, max = 160): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const needle = query.trim().toLowerCase();
    const at = needle ? clean.toLowerCase().indexOf(needle) : -1;
    const start = Math.max(0, (at >= 0 ? at : 0) - Math.floor(max / 3));
    const slice = clean.slice(start, start + max);
    return `${start > 0 ? '…' : ''}${slice}${start + max < clean.length ? '…' : ''}`;
}

export function summarizeTool(text: string): string {
    const line = text.split('\n').find((part) => part.trim()) ?? '';
    return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/** A tool failure in words the model can use, without keys or stacks. */
export function toolError(error: unknown): string {
    const issues = (error as { issues?: Array<{ message?: string; path?: unknown[] }> } | null)?.issues;
    if (Array.isArray(issues) && issues.length) return issues.slice(0, 3).map((issue) => `${issue.path?.length ? `${issue.path.join('.')}: ` : ''}${issue.message ?? 'invalid'}`).join('; ');
    return sanitizeError(error).split('\n')[0]!.slice(0, 300);
}
