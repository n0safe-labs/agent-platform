/**
 * Cross-repository access scoping.
 *
 * A repository config declares the repositories its jobs may touch. Anything
 * outside that scope is refused, so an issue author can never make the agent
 * read or write an unrelated repository.
 */

export interface RepoScope {
    /** The repository the config belongs to. Always in scope. */
    primary: string;
    /** Additional repositories this repository's jobs may access. */
    allowed: readonly string[];
}

export function normalizeFullName(fullName: string): string {
    return fullName.trim().toLowerCase();
}

export function isInScope(scope: RepoScope, target: string): boolean {
    const normalized = normalizeFullName(target);
    if (normalized === normalizeFullName(scope.primary)) return true;
    return scope.allowed.some((repo) => normalizeFullName(repo) === normalized);
}

export class ScopeViolationError extends Error {
    constructor(target: string) {
        super(`Repository "${target}" is outside the configured agent scope`);
        this.name = 'ScopeViolationError';
    }
}

export function assertInScope(scope: RepoScope, target: string): void {
    if (!isInScope(scope, target)) {
        throw new ScopeViolationError(target);
    }
}

/** Filter a list of repository references down to the ones in scope. */
export function filterInScope<T extends { repositoryFullName: string }>(scope: RepoScope, refs: readonly T[]): T[] {
    return refs.filter((ref) => isInScope(scope, ref.repositoryFullName));
}
