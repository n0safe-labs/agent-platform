/**
 * Pure delivery logic: alert checklists, readiness verdicts, changeset ordering and publication states, rollback
 * verdicts and preview health. No I/O, so each rule is tested without a server (see delivery.spec.ts).
 */

export type AlertSource = 'dependabot' | 'code_scanning' | 'secret_scanning';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown';

const ALERT_LABEL: Record<AlertSource, string> = {
    dependabot: 'dependency',
    code_scanning: 'code-scanning',
    secret_scanning: 'secret',
};

/** What a person checks before the fix counts as done: the same shape for every alert, so a queue can be read at a glance. */
export function securityFixChecklist(source: AlertSource, severity: Severity): string[] {
    const base = [
        `The ${ALERT_LABEL[source]} alert is closed on the host (or explained why it stays open)`,
        'The affected tests, build and lint pass with the fix',
        'No other version of the affected component is still reachable at runtime',
    ];
    if (source === 'secret_scanning') return ['The secret is revoked and rotated, not only removed from the code', 'History and caches no longer contain the secret', ...base.slice(1)];
    if (severity === 'critical' || severity === 'high') base.push('The advisory (CVE/GHSA) or rule id is quoted in the pull request, so the fix can be audited');
    return base;
}

/** The task the agent is given: the alert in full, then the checklist it must satisfy. */
export function securityFixPrompt(input: { repository: string; source: AlertSource; number: number; title: string; severity: Severity; description: string; remediation: string; advisory?: string | null; path?: string | null; url?: string | null }): string {
    const lines = [
        `Fix the ${ALERT_LABEL[input.source]} alert #${input.number} in ${input.repository}: ${input.title}`,
        `Severity: ${input.severity}.`,
        input.url ? `Alert: ${input.url}` : null,
        input.path ? `Affected path: ${input.path}` : null,
        input.advisory ? `Advisory: ${input.advisory}` : null,
        input.description ? `Details:\n${input.description}` : null,
        input.remediation ? `Suggested remediation: ${input.remediation}` : null,
        'Open one pull request with the smallest change that fixes it. Do not change unrelated code or bump anything else.',
        'Before you finish, satisfy every item of this checklist and say how:',
        ...securityFixChecklist(input.source, input.severity).map((item, index) => `${index + 1}. ${item}`),
    ];
    return lines.filter(Boolean).join('\n');
}

export type ReadinessCheck = { id: 'evaluations' | 'checks' | 'approvals' | 'incidents' | 'preview'; label: string; status: 'pass' | 'block' | 'skip'; detail: string; evidence: string | null };

/** Any block blocks: a gate that can be skipped is not a gate. */
export function readinessVerdict(checks: readonly ReadinessCheck[]): 'pass' | 'block' {
    return checks.some((check) => check.status === 'block') ? 'block' : 'pass';
}

export interface ChangesetRepoInput {
    repository: string;
    dependsOn: string[];
}

/**
 * Dependency order for a changeset: every repository comes after the ones it needs. Refuses duplicates, unknown
 * dependencies and cycles by name, so the person fixes it before any job runs.
 */
export function changesetOrder<T extends ChangesetRepoInput>(repositories: readonly T[]): T[] {
    const byName = new Map<string, T>();
    for (const entry of repositories) {
        const key = entry.repository.toLowerCase();
        if (byName.has(key)) throw new Error(`each repository may appear once: ${entry.repository} is listed twice`);
        byName.set(key, entry);
    }
    for (const entry of repositories) {
        for (const dependency of entry.dependsOn) {
            if (!byName.has(dependency.toLowerCase())) throw new Error(`${entry.repository} depends on ${dependency}, which is not in this changeset`);
            if (dependency.toLowerCase() === entry.repository.toLowerCase()) throw new Error(`${entry.repository} cannot depend on itself`);
        }
    }
    const ordered: T[] = [];
    const done = new Set<string>();
    const visiting = new Set<string>();
    const visit = (entry: T, trail: string[]): void => {
        const key = entry.repository.toLowerCase();
        if (done.has(key)) return;
        if (visiting.has(key)) throw new Error(`dependency cycle: ${[...trail, entry.repository].join(' -> ')}`);
        visiting.add(key);
        for (const dependency of entry.dependsOn) visit(byName.get(dependency.toLowerCase())!, [...trail, entry.repository]);
        visiting.delete(key);
        done.add(key);
        ordered.push(entry);
    };
    for (const entry of repositories) visit(entry, []);
    return ordered;
}

export type RepoPublication = 'pending' | 'published' | 'failed' | 'skipped' | 'blocked';

/**
 * Publication state of a repository. `blocked` is derived: a repository whose dependency failed, was skipped or is
 * itself blocked cannot publish, so a partial failure stops precisely at the branch that needed it.
 */
export function changesetPublication(states: ReadonlyArray<{ repository: string; dependsOn: string[]; status: Exclude<RepoPublication, 'blocked'> }>): RepoPublication[] {
    const indexOf = new Map(states.map((state, index) => [state.repository.toLowerCase(), index]));
    const blocked = new Set<number>();
    let changed = true;
    // Blocked travels down the dependency graph: a repository that needs a failed one cannot publish either.
    while (changed) {
        changed = false;
        for (const [index, state] of states.entries()) {
            if (blocked.has(index) || state.status !== 'pending') continue;
            const dependencyBlocked = state.dependsOn.some((dependency) => {
                const dependencyIndex = indexOf.get(dependency.toLowerCase());
                if (dependencyIndex === undefined) return false;
                return blocked.has(dependencyIndex) || states[dependencyIndex].status === 'failed' || states[dependencyIndex].status === 'skipped';
            });
            if (dependencyBlocked) {
                blocked.add(index);
                changed = true;
            }
        }
    }
    return states.map((state, index) => (blocked.has(index) ? 'blocked' : state.status));
}

/** A changeset with some published and some failed repositories is `partial`, not a success. */
export function changesetState(states: readonly RepoPublication[]): 'proposed' | 'partial' | 'published' | 'failed' {
    const live = states.filter((state) => state !== 'blocked');
    if (!live.length || live.every((state) => state === 'pending')) return 'proposed';
    if (live.every((state) => state === 'published')) return 'published';
    if (live.every((state) => state === 'failed' || state === 'skipped')) return 'failed';
    return 'partial';
}

/** The coordinator job: one job proposes the edits; each repository publishes on its own. */
export function changesetPrompt(input: { title: string; summary: string; repositories: ReadonlyArray<{ repository: string; instruction: string; baseRef?: string | null }> }): string {
    return [
        `Propose a changeset across ${input.repositories.length} repositories: ${input.title}`,
        input.summary,
        'Do the repositories in this order (each depends on the ones before it). Finish and publish one before starting the next:',
        ...input.repositories.map((entry, index) => `${index + 1}. ${entry.repository}${entry.baseRef ? ` (base ${entry.baseRef})` : ''}: ${entry.instruction}`),
        'For each repository open one pull request and report its URL. If one fails, stop the repositories that depend on it, do the independent ones, and say exactly which succeeded, failed and were blocked: a partial changeset must be readable, never silent.',
    ].join('\n');
}

export function rollbackVerdict(assertions: ReadonlyArray<{ status: 'pass' | 'fail' | 'skipped' }>): 'pass' | 'block' {
    return assertions.some((assertion) => assertion.status !== 'pass') ? 'block' : 'pass';
}

export interface RollbackPlanInput {
    repository: string;
    environment?: string | null;
    fromVersion?: string | null;
    toVersion?: string | null;
}

/** What a rehearsal must do, in order: deploy, prove it, roll back, prove the rollback, prove traffic. */
export function rollbackSteps(input: RollbackPlanInput): Array<{ order: number; name: string; detail: string; assertion: string }> {
    const from = input.fromVersion ?? 'the current version';
    const to = input.toVersion ?? 'the previous version';
    const where = input.environment ?? 'staging';
    return [
        { order: 1, name: 'Deploy the candidate', detail: `Deploy ${from} to ${where} and wait for it to be ready.`, assertion: 'The deployment reports success and the version endpoint serves the candidate.' },
        { order: 2, name: 'Prove the candidate', detail: 'Run the health check and the smoke checks against the candidate.', assertion: 'Health and smoke checks pass, so a rollback has something healthy to return to later.' },
        { order: 3, name: 'Roll back', detail: `Roll ${where} back to ${to} with the same procedure an operator would use, not a redeploy of the old commit by hand.`, assertion: 'The rollback reports success and the version endpoint serves the previous version.' },
        { order: 4, name: 'Prove the rollback', detail: 'Run the same health and smoke checks again.', assertion: 'Health and smoke checks pass after the rollback.' },
        { order: 5, name: 'Prove traffic', detail: 'Read the traffic split and error rate for a few minutes after the rollback.', assertion: 'All traffic is on the previous version and no error-rate or 5xx spike follows the switch.' },
        { order: 6, name: 'Record', detail: 'Save the timings, versions and traffic readings with this plan.', assertion: 'The report states what was observed, including anything that did not match.' },
    ];
}

export type PreviewHealth = 'unknown' | 'healthy' | 'unreachable' | 'unsafe';

/** A preview is healthy when it answers below 500: a 404 on `/` is still a running service. */
export function previewHealth(status: number | null, error?: string | null): { health: PreviewHealth; detail: string } {
    if (status === null) return { health: 'unreachable', detail: error?.slice(0, 300) || 'no answer' };
    if (status >= 500) return { health: 'unreachable', detail: `HTTP ${status}` };
    if (status >= 400) return { health: 'healthy', detail: `HTTP ${status} (the service answered)` };
    return { health: 'healthy', detail: `HTTP ${status}` };
}
