/** Pure helpers behind the code-host cards (projects, pull requests, commits, releases, checks, inbox, stats, proposal). No UI. */
import type { Tone } from '@/components/app/kit';
import { isRepositoryName } from '@/lib/assistant';

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const clean = (value: string | null | undefined): string => (value ?? '').trim();

// ---------------------------------------------------------------------------------------------------------------------
// Projects

export interface ProjectRow {
    label: string;
    platform: string | null;
    /** Only when different from the label. */
    scope: string | null;
    /** Only when different from the label and the scope. */
    repository: string | null;
    /** Only when different from everything above: the muted subtitle. */
    note: string | null;
}

/** Every distinct string once: the scope, repository and note are dropped when they only repeat what is already shown. */
export function projectRow(item: { label: string; scope: string | null; platform: string | null; repository: string | null; note: string | null }): ProjectRow {
    const label = clean(item.label);
    const shown = [label];
    const fresh = (value: string | null): string | null => {
        const text = clean(value);
        if (!text || shown.some((entry) => same(entry, text))) return null;
        shown.push(text);
        return text;
    };
    const scope = fresh(item.scope);
    const repository = fresh(item.repository);
    const note = fresh(item.note);
    return { label, platform: item.platform, scope, repository, note };
}

/** Rows that are the same project (same platform and label) once, order kept. */
export function distinctProjects<T extends { label: string; platform: string | null }>(items: T[]): T[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        const key = `${(item.platform ?? '').toLowerCase()}|${clean(item.label).toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export const PROJECTS_SHOWN = 5;

/** The first `max` rows, or all of them once expanded; `hidden` is what "Show N more" would reveal. */
export function limitRows<T>(items: T[], expanded: boolean, max = PROJECTS_SHOWN): { shown: T[]; hidden: number } {
    if (expanded || items.length <= max) return { shown: items, hidden: 0 };
    return { shown: items.slice(0, max), hidden: items.length - max };
}

/** What "Use" puts in the composer: `owner/name`, from the repository when it looks like one, else the label. */
export function projectUseText(item: { label: string; repository: string | null }): string {
    const repository = clean(item.repository);
    if (isRepositoryName(repository)) return repository;
    return clean(item.label);
}

// ---------------------------------------------------------------------------------------------------------------------
// Pull requests

export type PrState = 'open' | 'draft' | 'merged' | 'closed';

const PR_STATE: Record<PrState, { label: string; tone: Tone }> = {
    open: { label: 'Open', tone: 'ok' },
    draft: { label: 'Draft', tone: 'plain' },
    merged: { label: 'Merged', tone: 'info' },
    closed: { label: 'Closed', tone: 'err' },
};

/** The badge of a pull request: a draft is shown as a draft while it is open. */
export function prStateMeta(state: string, draft: boolean): { kind: PrState; label: string; tone: Tone } {
    const kind: PrState = state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : draft ? 'draft' : 'open';
    return { kind, ...PR_STATE[kind] };
}

export type ChecksState = 'success' | 'failure' | 'pending' | 'none' | 'skipped';

const CHECKS: Record<ChecksState, { label: string; tone: Tone }> = {
    success: { label: 'Checks passed', tone: 'ok' },
    failure: { label: 'Checks failed', tone: 'err' },
    pending: { label: 'Checks running', tone: 'warn' },
    none: { label: 'No checks', tone: 'plain' },
    skipped: { label: 'Skipped', tone: 'plain' },
};

/** The dot and tooltip of the checks of a pull request; null when the host did not say. */
export function checksMeta(state: string | null | undefined): { kind: ChecksState; label: string; tone: Tone } | null {
    if (!state || state === 'none') return null;
    const kind: ChecksState = state === 'success' || state === 'failure' || state === 'pending' || state === 'skipped' ? state : 'none';
    return { kind, ...CHECKS[kind] };
}

/** The first `max` labels and how many were left out. */
export function limitLabels(labels: string[], max = 3): { shown: string[]; more: number } {
    const distinct = [...new Set(labels.map(clean).filter(Boolean))];
    return { shown: distinct.slice(0, max), more: Math.max(0, distinct.length - max) };
}

/** `head → base`, branch names as the host gave them. */
export const branchPath = (headRef: string, baseRef: string): string => `${clean(headRef) || '?'} → ${clean(baseRef) || '?'}`;

/** Ready-made messages for the Review and Test buttons. */
export const reviewMessage = (repository: string, number: number): string => `Review ${repository}#${number}`;
export const testMessage = (repository: string, number: number): string => `Test ${repository}#${number}`;

/** Share of the change that is additions and deletions, for the little bar; null when the host gave no counts. */
export function diffShare(additions: number | null | undefined, deletions: number | null | undefined): { add: number; del: number; addPct: number; delPct: number } | null {
    if (additions === null || additions === undefined || deletions === null || deletions === undefined) return null;
    const add = Math.max(0, additions);
    const del = Math.max(0, deletions);
    const total = add + del;
    if (!total) return { add, del, addPct: 0, delPct: 0 };
    const addPct = Math.round((add / total) * 100);
    return { add, del, addPct, delPct: 100 - addPct };
}

/** "3 files changed", "1 file changed", empty when unknown. */
export function filesChanged(count: number | null | undefined): string {
    if (count === null || count === undefined) return '';
    return `${count} file${count === 1 ? '' : 's'} changed`;
}

/** The badge of "can this merge right now". */
export function mergeableMeta(mergeable: boolean | null | undefined): { label: string; tone: Tone } {
    if (mergeable === true) return { label: 'Can merge', tone: 'ok' };
    if (mergeable === false) return { label: 'Conflicts', tone: 'err' };
    return { label: 'Merge status unknown', tone: 'plain' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Commits and releases

export const shortSha = (sha: string, length = 7): string => clean(sha).slice(0, length);

/** The subject of a commit message. */
export function firstLine(message: string): string {
    return clean(message).split(/\r?\n/)[0]?.trim() ?? '';
}

/** What a release is called: its name, or the tag when the name is empty or the same. */
export function releaseTitle(release: { tag: string; name: string }): { tag: string; name: string | null } {
    const name = clean(release.name);
    return { tag: clean(release.tag), name: !name || same(name, release.tag) ? null : name };
}

export const releaseReviewMessage = (repository: string, tag: string): string => `Review the release ${clean(tag)} of ${clean(repository)}`;

// ---------------------------------------------------------------------------------------------------------------------
// Checks

export type CheckStatus = 'success' | 'failure' | 'pending' | 'skipped';

const CHECK_RANK: Record<CheckStatus, number> = { failure: 0, pending: 1, success: 2, skipped: 3 };

/** Failing checks first, then running ones, passing, skipped; the order within a group is kept. */
export function sortChecks<T extends { status: string }>(items: T[]): T[] {
    const rank = (status: string): number => CHECK_RANK[status as CheckStatus] ?? 4;
    return items.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item.status) - rank(b.item.status) || a.index - b.index).map((entry) => entry.item);
}

/** The header of a checks card: the overall state in words, with counts of what failed or runs. */
export function checksHeadline(state: string, items: Array<{ status: string }>): { label: string; tone: Tone } {
    const failed = items.filter((item) => item.status === 'failure').length;
    const pending = items.filter((item) => item.status === 'pending').length;
    if (state === 'failure') return { label: failed ? `${failed} of ${items.length} failing` : 'Failing', tone: 'err' };
    if (state === 'pending') return { label: pending ? `${pending} still running` : 'Running', tone: 'warn' };
    if (state === 'success') return { label: items.length ? `All ${items.length} passed` : 'Passing', tone: 'ok' };
    return { label: 'No checks', tone: 'plain' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Inbox, stats, proposal

export type InboxKind = 'repository_access' | 'capability' | 'person' | 'environment';

const INBOX: Record<InboxKind, { label: string; tone: Tone }> = {
    repository_access: { label: 'Repository access', tone: 'warn' },
    capability: { label: 'Capability', tone: 'info' },
    person: { label: 'Person', tone: 'plain' },
    environment: { label: 'Environment', tone: 'warn' },
};

export function inboxMeta(kind: string): { kind: InboxKind; label: string; tone: Tone } {
    const known: InboxKind = kind === 'repository_access' || kind === 'capability' || kind === 'person' || kind === 'environment' ? kind : 'capability';
    return { kind: known, ...INBOX[known] };
}

/** Number tiles: those without a value are left out, hints trimmed to nothing when empty. */
export function statTiles(items: Array<{ label: string; value: string; hint: string | null }>): Array<{ label: string; value: string; hint: string | null }> {
    return items.filter((item) => clean(item.value) || clean(item.label)).map((item) => ({ label: clean(item.label), value: clean(item.value) || '—', hint: clean(item.hint) || null }));
}

export type ProposalStatus = 'pending' | 'confirmed' | 'cancelled' | 'failed';

const PROPOSAL: Record<ProposalStatus, { label: string; tone: Tone }> = {
    pending: { label: 'Waiting for you', tone: 'warn' },
    confirmed: { label: 'Confirmed', tone: 'ok' },
    cancelled: { label: 'Cancelled', tone: 'plain' },
    failed: { label: 'Failed', tone: 'err' },
};

export function proposalMeta(status: string): { status: ProposalStatus; label: string; tone: Tone } {
    const known: ProposalStatus = status === 'confirmed' || status === 'cancelled' || status === 'failed' ? status : 'pending';
    return { status: known, ...PROPOSAL[known] };
}

export type ProposalIcon = 'review' | 'test' | 'investigate' | 'message' | 'save' | 'other';

/** The icon family of a proposal kind; anything unknown is `other`. */
export function proposalKind(kind: string): ProposalIcon {
    const value = kind.trim().toLowerCase();
    return value === 'review' || value === 'test' || value === 'investigate' || value === 'message' || value === 'save' ? value : 'other';
}

/** The decision buttons are live only while it is pending and no call is in flight. */
export const canDecide = (status: string, inFlight: boolean): boolean => proposalMeta(status).status === 'pending' && !inFlight;

/** Details with an empty label or value left out. */
export const proposalDetails = (details: Array<{ label: string; value: string }>): Array<{ label: string; value: string }> => details.filter((detail) => clean(detail.label) && clean(detail.value));
