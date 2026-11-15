import type { AuditFinding } from '@/lib/safety-console';

/**
 * Blocked and refused events out of a safety scan: a denial the runtime recorded, or a message that says an action
 * was blocked, refused, rejected or forbidden. Pure so the filters and counts can be tested without the API.
 */

const BLOCKED = /\b(?:blocked|refused|denied|forbidden|not allowed|rejected|disallowed)\b/i;

export function isBlockedFinding(finding: Pick<AuditFinding, 'type' | 'message' | 'categories'>): boolean {
    return finding.categories.includes('denied') || BLOCKED.test(finding.message) || BLOCKED.test(finding.type);
}

export interface BlockedFilter {
    /** Exact repository name; '' means every repository. */
    repository?: string;
    /** Matched against the reason, the event type and the job title. */
    query?: string;
}

/** Newest first, narrowed by repository and a free-text reason search. */
export function blockedEvents(findings: ReadonlyArray<AuditFinding>, filter: BlockedFilter = {}): AuditFinding[] {
    const repository = (filter.repository ?? '').trim();
    const needle = (filter.query ?? '').trim().toLowerCase();
    return findings
        .filter((finding) => isBlockedFinding(finding))
        .filter((finding) => !repository || finding.repositoryFullName === repository)
        .filter((finding) => !needle || [finding.message, finding.type, finding.jobTitle].some((value) => value.toLowerCase().includes(needle)))
        .sort((a, b) => b.at.localeCompare(a.at));
}

/** The repositories that appear in the scan, for the filter picker. */
export function blockedRepositories(findings: ReadonlyArray<AuditFinding>): string[] {
    return [...new Set(findings.filter(isBlockedFinding).map((finding) => finding.repositoryFullName))].sort((a, b) => a.localeCompare(b));
}
