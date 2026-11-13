import { describeTarget, parseReviewTarget, type ConcreteReviewTarget } from './review-target';

/**
 * Turns a link to "something on a code host" into a concrete review target, with no network and no knowledge of any one
 * platform's API: only of how the well-known hosts shape their addresses. A platform plugin that owns an unusual host can still
 * claim its links first through the optional `resolveUrl` hook of the plugin SDK; this is the generic fallback.
 *
 * GitHub-style (GitHub, Gitea, Forgejo, GitHub Enterprise):
 *   /owner/repo/pull/N            /owner/repo/issues/N         /owner/repo/commit/SHA      /owner/repo/pull/N/commits/SHA
 *   /owner/repo/releases/tag/T    /owner/repo/compare/a...b    /owner/repo/tree/REF/path   /owner/repo/blob/REF/path
 * GitLab-style (the repository is everything before `/-/`, so nested groups work):
 *   /group/sub/repo/-/merge_requests/N    /-/issues/N    /-/work_items/N    /-/commit/SHA
 *   /-/releases/T    /-/tags/T    /-/compare/a...b    /-/tree/REF/path
 */
export interface ResolvedTargetUrl {
    /** Lowercase `host[:port]` of the link, to find the platform it belongs to. */
    host: string;
    origin: string;
    flavor: 'github' | 'gitlab';
    /** `owner/name`, or `group/subgroup/name`. */
    repository: string;
    target: ConcreteReviewTarget;
    /** What was understood, for events and error messages. */
    understood: string;
}
export type TargetUrlResult = ({ ok: true } & ResolvedTargetUrl) | { ok: false; message: string; host?: string };

const SHA = /^[0-9a-f]{7,64}$/i;
const NUMBER = /^[1-9][0-9]{0,9}$/;

const decode = (segment: string): string => {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
};

interface Parsed {
    target: unknown;
}

/** What the part of the address after the repository points at. `null` when it is a page this does not know. */
function parseRest(rest: string[], gitlab: boolean): Parsed | string {
    const [kind, ...tail] = rest;
    const first = tail[0] ?? '';
    switch (kind) {
        case 'pull':
        case 'pulls':
        case 'merge_requests':
            if (!NUMBER.test(first)) return 'a pull or merge request link without a number';
            if (tail[1] === 'commits' && tail[2] && SHA.test(tail[2])) return { target: { type: 'commits', shas: [tail[2]] } };
            return { target: { type: 'pull_request', number: Number(first) } };
        case 'issues':
        case 'work_items':
            if (!NUMBER.test(first)) return 'an issue link without a number';
            return { target: { type: 'ticket', number: Number(first) } };
        case 'commit':
            if (!SHA.test(first)) return `a commit link whose id "${first}" is not a commit sha`;
            return { target: { type: 'commits', shas: [first.toLowerCase()] } };
        case 'releases':
        case 'tags': {
            // GitHub: /releases/tag/<tag>; GitLab: /-/releases/<tag> and /-/tags/<tag>. A tag may contain slashes.
            const parts = !gitlab && tail[0] === 'tag' ? tail.slice(1) : tail;
            if (!parts.length || (!gitlab && kind === 'releases' && tail[0] !== 'tag')) return 'a releases page, not one release (open a release and use its link)';
            return { target: { type: 'release', tag: parts.join('/') } };
        }
        case 'compare': {
            const spec = tail.join('/');
            const split = spec.includes('...') ? spec.split('...') : spec.split('..');
            if (split.length !== 2 || !split[0] || !split[1]) return 'a compare link that does not name both ends (a...b)';
            if (split.some((end) => end.includes(':'))) return 'a compare link between forks (owner:branch); give both ends as branches, tags or commits of one repository';
            return { target: { type: 'range', base: split[0], head: split[1] } };
        }
        case 'tree':
        case 'blob': {
            if (!tail.length) return { target: { type: 'repository', paths: [] } };
            // A branch name can contain slashes, which the address cannot tell from the path: the first segment is taken as the ref.
            const path = tail.slice(1).join('/');
            return { target: { type: 'repository', ref: tail[0], paths: path ? [path] : [] } };
        }
        default:
            return `a link to "${kind ?? ''}", which is not a pull request, issue, commit, release, compare or tree page`;
    }
}

const GITHUB_MARKERS = new Set(['pull', 'pulls', 'issues', 'commit', 'releases', 'compare', 'tree', 'blob']);

export function resolveTargetUrl(input: string): TargetUrlResult {
    let url: URL;
    try {
        url = new URL(input.trim());
    } catch {
        return { ok: false, message: `“${input.slice(0, 120)}” is not a web address` };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, message: 'Only http(s) links can be followed' };
    const host = url.host.toLowerCase();
    const segments = url.pathname.split('/').filter(Boolean).map(decode);

    let flavor: 'github' | 'gitlab';
    let repoSegments: string[];
    let rest: string[];
    const dash = segments.indexOf('-');
    if (dash >= 2) {
        flavor = 'gitlab';
        repoSegments = segments.slice(0, dash);
        rest = segments.slice(dash + 1);
    } else {
        const marker = segments.findIndex((segment, index) => index >= 2 && GITHUB_MARKERS.has(segment));
        if (marker < 0) {
            return { ok: false, host, message: `The link to ${host} does not point at a pull request, issue, commit, release, compare page or tree (understood path: /${segments.slice(0, 4).join('/')})` };
        }
        flavor = 'github';
        repoSegments = segments.slice(0, marker);
        rest = segments.slice(marker);
    }
    if (repoSegments.length < 2 || !rest.length) return { ok: false, host, message: `The link to ${host} does not name a repository and what in it to look at` };
    const repository = repoSegments.join('/').replace(/\.git$/, '');
    const parsed = parseRest(rest, flavor === 'gitlab');
    if (typeof parsed === 'string') return { ok: false, host, message: `Understood a ${flavor === 'gitlab' ? 'GitLab' : 'GitHub'}-style link to ${repository} on ${host}, but it is ${parsed}` };
    const target = parseReviewTarget(parsed.target);
    if (!target || target.type === 'url') return { ok: false, host, message: `Understood a link to ${repository} on ${host}, but what it points at is not a valid ref or commit` };
    return { ok: true, host, origin: url.origin, flavor, repository, target, understood: `${describeTarget(target)} of ${repository} on ${host}` };
}

/** A platform that may own a link: its id and the web addresses its pages live on. */
export interface PlatformHosts {
    id: string;
    webBases: readonly string[];
}

const WELL_KNOWN_WEB_BASES: Readonly<Record<string, string>> = { github: 'https://github.com', gitlab: 'https://gitlab.com' };
const URL_KEYS = /^(baseUrl|webUrl|siteUrl|instanceUrl|serverUrl|url|host)$/i;

/**
 * The web addresses a platform's pages live on, from what the operator configured (any setting named like an address); when it
 * configured none, the public address of a well-known platform. A plugin whose pages live elsewhere (GitHub Enterprise) can claim
 * its links itself with the SDK's `resolveUrl`.
 */
export function webBasesOf(pluginId: string, config: Readonly<Record<string, unknown>>): string[] {
    const bases: string[] = [];
    for (const [key, value] of Object.entries(config)) {
        if (!URL_KEYS.test(key) || typeof value !== 'string') continue;
        try {
            const url = new URL(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
            if ((url.protocol === 'http:' || url.protocol === 'https:') && !bases.includes(url.origin)) bases.push(url.origin);
        } catch {
            // not an address
        }
    }
    return bases.length ? bases : WELL_KNOWN_WEB_BASES[pluginId] ? [WELL_KNOWN_WEB_BASES[pluginId]] : [];
}

/** Which platform a link's host belongs to: exact `host[:port]` match against the platforms' web addresses; null when none or several. */
export function platformForHost(host: string, platforms: readonly PlatformHosts[]): string | null {
    const wanted = host.toLowerCase();
    const matches = platforms.filter((platform) =>
        platform.webBases.some((base) => {
            try {
                return new URL(base).host.toLowerCase() === wanted;
            } catch {
                return false;
            }
        }),
    );
    return matches.length === 1 ? matches[0].id : null;
}

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/;

/** `owner/name` or `<code platform>:owner/name`: the prefix only counts when it names a known code host. */
export function splitRepositoryRef(input: string, codeHosts: readonly string[]): { codePlugin: string | null; repository: string } | null {
    const text = input.trim();
    const colon = text.indexOf(':');
    let codePlugin: string | null = null;
    let repository = text;
    if (colon > 0 && !text.includes('://')) {
        const prefix = text.slice(0, colon).toLowerCase();
        if (codeHosts.includes(prefix)) {
            codePlugin = prefix;
            repository = text.slice(colon + 1).trim();
        }
    }
    repository = repository.replace(/\.git$/, '');
    return REPOSITORY.test(repository) ? { codePlugin, repository } : null;
}
