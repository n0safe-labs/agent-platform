import { z } from 'zod';
import { normalizeFullName } from './scope';

/**
 * Repository access for a job: what the project grants, plus what an admin approved for the job.
 *
 * The agent holds no credentials, so asking for more is a fenced block in its final answer (works with every
 * provider, like `agent-spawn`). The controller treats it as untrusted: it parks the job and an admin decides.
 *
 *     ```agent-access
 *     {"requests":[{"repository":"owner/name","access":"write","reason":"the API change lives there"}]}
 *     ```
 */
export type AccessMode = 'read' | 'write';

export interface RepoGrant {
    codePlugin: string;
    repository: string;
    access: AccessMode;
    /** What the repository is for, as the operator wrote it. */
    purpose: string;
    baseBranch: string | null;
    /** Where the grant comes from: the project, the legacy scope list, an approved request, or a platform link (the ticket names it). */
    via: 'project' | 'legacy' | 'request' | 'link';
}

/** Short names too generic to count as "the ticket is about this repository". */
const GENERIC_NAMES = new Set(['app', 'api', 'web', 'lib', 'libs', 'docs', 'core', 'common', 'utils', 'shared', 'main', 'test', 'tests', 'infra', 'tools', 'site', 'server', 'client', 'front', 'back', 'backend', 'frontend']);

const squash = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, '-');

/**
 * Which of these repositories the text really talks about: its full path (`acme/admin-api`) or its distinctive short name
 * (`admin-api`, also written `admin api` or `admin_api`) as a whole word. Generic names (`api`, `web`, `docs`) never count on
 * their own: a ticket that says "the API" must not pull in every repository called api. Best first (longer names first).
 */
export function mentionedRepositories<T extends { repository: string }>(text: string, candidates: readonly T[]): T[] {
    const haystack = ` ${squash(text)} `.replace(/[^a-z0-9/.-]+/g, ' ');
    const hits: Array<{ item: T; weight: number }> = [];
    for (const item of candidates) {
        const full = squash(item.repository);
        const short = full.split('/').pop() ?? full;
        const word = (needle: string) => new RegExp(`(^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(haystack);
        if (full.includes('/') && word(full)) hits.push({ item, weight: full.length + 100 });
        else if (short.length >= 4 && !GENERIC_NAMES.has(short) && word(short)) hits.push({ item, weight: short.length });
    }
    return hits.sort((a, b) => b.weight - a.weight).map((hit) => hit.item);
}

export interface AccessRequest {
    codePlugin: string;
    repository: string;
    access: AccessMode;
    reason: string;
}

export const MAX_ACCESS_REQUESTS = 5;
/** `owner/name`, and GitLab's nested groups (`group/sub/project`). */
export const REPOSITORY_PATTERN = /^(?!\.+(?:\/|$))[A-Za-z0-9_.-]+(?:\/(?!\.+(?:\/|$))[A-Za-z0-9_.-]+)+$/; // no `.`/`..` segments

/** A work scope: a repository path, a nested group path, or a project key (`PROJ`). */
export const SCOPE_PATTERN = /^(?!\.+(?:\/|$))[A-Za-z0-9_.-]+(?:\/(?!\.+(?:\/|$))[A-Za-z0-9_.-]+)*$/;

const requestSchema = z.object({
    repository: z.string().trim().max(200).regex(REPOSITORY_PATTERN, 'repository must look like owner/name'),
    platform: z.string().trim().max(64).optional(),
    access: z.enum(['read', 'write']).default('read'),
    reason: z.string().trim().max(1000).default(''),
});

const FENCE = /```agent-access[ \t]*\r?\n([\s\S]*?)```/g;

const key = (codePlugin: string, repository: string) => `${codePlugin}:${normalizeFullName(repository)}`;

export function parseAccessRequests(output: string | null | undefined, defaultPlugin: string): { requests: AccessRequest[]; problems: string[] } {
    const requests: AccessRequest[] = [];
    const problems: string[] = [];
    if (!output) return { requests, problems };
    for (const match of output.matchAll(FENCE)) {
        let json: unknown;
        try {
            json = JSON.parse(match[1]);
        } catch {
            problems.push('agent-access block is not valid JSON');
            continue;
        }
        const list = (json as { requests?: unknown })?.requests;
        if (!Array.isArray(list)) {
            problems.push('agent-access block has no "requests" list');
            continue;
        }
        for (const [index, raw] of list.entries()) {
            const parsed = requestSchema.safeParse(raw);
            if (!parsed.success) {
                problems.push(`access request #${index + 1} is invalid: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
                continue;
            }
            const { platform, ...rest } = parsed.data;
            requests.push({ ...rest, codePlugin: platform || defaultPlugin });
        }
    }
    // One entry per repository (the strongest access asked), capped.
    const merged = new Map<string, AccessRequest>();
    for (const request of requests) {
        const existing = merged.get(key(request.codePlugin, request.repository));
        if (!existing || (existing.access === 'read' && request.access === 'write')) merged.set(key(request.codePlugin, request.repository), request);
    }
    const unique = [...merged.values()];
    if (unique.length > MAX_ACCESS_REQUESTS) problems.push(`only the first ${MAX_ACCESS_REQUESTS} access requests are considered`);
    return { requests: unique.slice(0, MAX_ACCESS_REQUESTS), problems };
}

export function stripAccessBlocks(output: string): string {
    return output.replace(FENCE, '').trim();
}

/** One grant per repository, `write` winning over `read`; the job's primary repository is never listed (it is /workspace). */
export function mergeGrants(primary: { codePlugin: string; repository: string }, grants: readonly RepoGrant[]): RepoGrant[] {
    const primaryKey = key(primary.codePlugin, primary.repository);
    const out = new Map<string, RepoGrant>();
    for (const grant of grants) {
        const k = key(grant.codePlugin, grant.repository);
        if (k === primaryKey) continue;
        const existing = out.get(k);
        if (!existing) out.set(k, grant);
        else if (existing.access === 'read' && grant.access === 'write') out.set(k, { ...grant, purpose: grant.purpose || existing.purpose });
    }
    return [...out.values()];
}

/** The requests the job does not already satisfy (asking for what it has is not a reason to stop). */
export function unmetRequests(primary: { codePlugin: string; repository: string }, grants: readonly RepoGrant[], requests: readonly AccessRequest[]): AccessRequest[] {
    const have = new Map(mergeGrants(primary, grants).map((grant) => [key(grant.codePlugin, grant.repository), grant.access]));
    return requests.filter((request) => {
        if (key(request.codePlugin, request.repository) === key(primary.codePlugin, primary.repository)) return false;
        const current = have.get(key(request.codePlugin, request.repository));
        return !current || (current === 'read' && request.access === 'write');
    });
}

/** Directory of a granted repository inside the worker, relative to /workspace. */
export function grantDir(grant: Pick<RepoGrant, 'access' | 'repository'>): string {
    return `${grant.access === 'write' ? '.repos' : '.scope'}/${grant.repository.replace(/\//g, '__')}`;
}
