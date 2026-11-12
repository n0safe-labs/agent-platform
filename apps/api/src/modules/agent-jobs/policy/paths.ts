/**
 * Path rules: which files a job may change. Pure and unit tested.
 *
 * Patterns are repository-relative: `docs/` (a directory and everything below), `src/**` (same, written out),
 * `*.md` (a markdown file in the root), a `**` followed by `/*.md` (markdown anywhere). `*` never crosses a
 * slash; `**` does. A leading slash is ignored.
 */

export interface PathRules {
    /** When non-empty, every changed file must match one of these. */
    allow: string[];
    /** A changed file matching any of these is refused (it wins over `allow`). */
    block: string[];
}

const cache = new Map<string, RegExp>();

function compile(pattern: string): RegExp {
    const cached = cache.get(pattern);
    if (cached) return cached;
    let p = pattern.trim().replace(/^\/+/, '');
    if (p.endsWith('/')) p += '**';
    let out = '';
    for (let i = 0; i < p.length; i++) {
        const c = p[i];
        if (c === '*') {
            if (p[i + 1] === '*') {
                i++;
                if (p[i + 1] === '/') {
                    i++;
                    out += '(?:.*/)?'; // `**/` also matches zero directories
                } else {
                    out += '.*';
                }
            } else {
                out += '[^/]*';
            }
        } else if (c === '?') {
            out += '[^/]';
        } else {
            out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    const regex = new RegExp(`^${out}$`, 'i');
    cache.set(pattern, regex);
    return regex;
}

export function matchesPattern(path: string, pattern: string): boolean {
    if (!pattern.trim()) return false;
    return compile(pattern).test(path);
}

/** The files among `paths` the rules refuse, with the reason. */
export function violations(paths: readonly string[], rules: PathRules): Array<{ path: string; reason: string }> {
    const out: Array<{ path: string; reason: string }> = [];
    const allow = rules.allow.filter((pattern) => pattern.trim());
    const block = rules.block.filter((pattern) => pattern.trim());
    for (const path of paths) {
        const blocked = block.find((pattern) => matchesPattern(path, pattern));
        if (blocked) {
            out.push({ path, reason: `blocked by the policy (${blocked})` });
        } else if (allow.length && !allow.some((pattern) => matchesPattern(path, pattern))) {
            out.push({ path, reason: 'outside the paths the policy allows' });
        }
    }
    return out;
}

/** Path rules of a running job: the policy that allowed it wins, the repository configuration is the fallback. */
export function pathRulesOf(
    snapshot: Record<string, unknown> | null | undefined,
    config: { allowedPaths?: string[] | null; blockedPaths?: string[] | null } | null | undefined,
): PathRules {
    const list = (value: unknown): string[] | null => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : null);
    return {
        allow: list(snapshot?.allowedPaths) ?? config?.allowedPaths ?? [],
        block: list(snapshot?.blockedPaths) ?? config?.blockedPaths ?? [],
    };
}
