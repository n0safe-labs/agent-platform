import { Injectable } from '@nestjs/common';
import { cleanTags, MAX_MEMORIES_PER_JOB, MEMORY_KINDS, type MemoryNote } from '@agent-platform/api-contracts';
import type { AgentJob } from '@/config/drizzle/schema';
import { AgentMemoriesRepository, feedbackBoost, memoryMeta, userTags, withMemoryMeta, type MemoryListFilter } from '../repositories/agent-memories.repository';
import type { AgentMemoryRow } from '@/config/drizzle/schema';
import { rank } from '../utils/retrieval';
import { jaccard, tokenize } from '../utils/similarity';
import { estimateTokens, MEMORY_TOKEN_BUDGET, omittedNote, selectWithinBudget } from '@/modules/prompt-preview/prompt-preview.logic';

/** The scope names. `global` is only ever written by people. */
export const GLOBAL_SCOPE = 'global';
export const projectScope = (job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>) => `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;
export const repositoryScope = (job: Pick<AgentJob, 'codePlugin' | 'repositoryFullName'>) => `repo:${job.codePlugin}:${job.repositoryFullName}`;

/** A new memory that says nearly the same as an existing one updates it instead of piling up. */
const SAME = 0.8;

/** A memory nobody was given in this long is probably not worth keeping. */
export const STALE_DAYS = 90;

/** How many conflicting pairs and cleanup suggestions one call may return, so a big scope stays readable. */
const CONFLICT_LIMIT = 50;

/**
 * Where a memory was learned is part of how much it applies here: a fact about this repository beats one about the whole
 * organisation when both match the ticket. `global` stays at 1 so a person's organization-wide rule is not buried.
 */
export const scopeBoost = (scope: string): number => (scope === GLOBAL_SCOPE ? 1 : scope.startsWith('repo:') ? 1.2 : 1.1);

/** A memory that is a warning about something that went wrong: a pitfall, or words that say so plainly. */
const FAILURE_WORDS = /\b(?:fail(?:ed|s|ure)?|broke(?:n)?|breaks?|regression|incident|pitfall|trap|blocked|caused|avoid|never|don.t|do not)\b/i;
export function isFailureMemory(row: Pick<AgentMemoryRow, 'kind' | 'title' | 'body'>): boolean {
    return row.kind === 'pitfall' || FAILURE_WORDS.test(`${row.title} ${row.body}`);
}

/* ── Conflicts and cleanup (pure: no database, no clock of their own) ─────────────────────────── */

export type ConflictKind = 'duplicate' | 'contradiction';

export interface MemoryConflict {
    aId: string;
    bId: string;
    aTitle: string;
    bTitle: string;
    scope: string;
    kind: ConflictKind;
    /** Token overlap of the two texts, in [0, 1]. */
    score: number;
    reason: string;
    suggestedMerge: { scope: string; kind: string; title: string; body: string; tags: string[]; pinned: boolean };
}

/** Words that mean the opposite of each other when one memory uses one and the other uses the other. */
const OPPOSITES: Array<{ left: RegExp; right: RegExp; label: string }> = [
    { left: /\balways\b|\bmandatory\b/, right: /\bnever\b|\bforbidden\b/, label: 'always / never' },
    { left: /\buse\b|\bprefer\b/, right: /\bavoid\b|\bdo not use\b|\bdon.t use\b/, label: 'use / avoid' },
    { left: /\benable\b/, right: /\bdisable\b/, label: 'enable / disable' },
    { left: /\brequired\b/, right: /\boptional\b/, label: 'required / optional' },
    { left: /\bsingle quotes?\b/, right: /\bdouble quotes?\b/, label: 'single quotes / double quotes' },
    { left: /\btabs?\b/, right: /\bspaces?\b/, label: 'tabs / spaces' },
];

const textOf = (row: Pick<AgentMemoryRow, 'title' | 'body'>) => `${row.title}\n${row.body}`;

function clip(text: string, max: number): string {
    const trimmed = text.trim();
    if (trimmed.length <= max) return trimmed;
    const head = trimmed.slice(0, Math.max(0, max - 1));
    const at = head.lastIndexOf(' ');
    return `${(at > 0 ? head.slice(0, at) : head).trimEnd()}…`;
}

/** The memory that would replace two duplicates: longest title, both texts, the pin, the tags. */
function suggestedMerge(a: AgentMemoryRow, b: AgentMemoryRow): MemoryConflict['suggestedMerge'] {
    const bodies = [...new Set([a.body.trim(), b.body.trim()].filter(Boolean))];
    return {
        scope: a.scope,
        kind: (b.body.trim().length > a.body.trim().length ? b.kind : a.kind) || 'fact',
        title: clip(a.title.length >= b.title.length ? a.title : b.title, 120),
        body: clip(bodies.join('\n\n'), 1500),
        tags: [...new Set([...userTags(a.tags), ...userTags(b.tags)])].slice(0, 6),
        pinned: a.pinned || b.pinned,
    };
}

/** The opposing pair the two texts disagree on, if any. Direction is reported from `a` to `b`. */
function opposition(a: string, b: string): { left: string; right: string; label: string } | null {
    for (const pair of OPPOSITES) {
        if (pair.left.test(a) && pair.right.test(b)) return { left: pair.left.exec(a)?.[0] ?? '', right: pair.right.exec(b)?.[0] ?? '', label: pair.label };
        if (pair.right.test(a) && pair.left.test(b)) return { left: pair.right.exec(a)?.[0] ?? '', right: pair.left.exec(b)?.[0] ?? '', label: pair.label };
    }
    return null;
}

/**
 * Memories in the same scope that say the same thing (duplicates) or the opposite thing (contradictions: one says always,
 * the other never; one says use, the other avoid). Lexical, so it is deterministic and explains itself; a paraphrase is missed.
 */
export function findConflicts(rows: readonly AgentMemoryRow[], options: { duplicateScore?: number; contradictionScore?: number } = {}): MemoryConflict[] {
    const duplicateScore = options.duplicateScore ?? SAME;
    const contradictionScore = options.contradictionScore ?? 0.25;
    const byScope = new Map<string, AgentMemoryRow[]>();
    for (const row of rows) {
        const list = byScope.get(row.scope);
        if (list) list.push(row);
        else byScope.set(row.scope, [row]);
    }
    const conflicts: MemoryConflict[] = [];
    for (const list of byScope.values()) {
        const tokens = list.map((row) => tokenize(textOf(row)));
        for (let i = 0; i < list.length; i += 1) {
            for (let j = i + 1; j < list.length; j += 1) {
                const a = list[i]!;
                const b = list[j]!;
                const score = jaccard(tokens[i]!, tokens[j]!);
                const opposite = opposition(textOf(a).toLowerCase(), textOf(b).toLowerCase());
                const kind: ConflictKind | null = score >= duplicateScore ? 'duplicate' : opposite && score >= contradictionScore ? 'contradiction' : null;
                if (!kind) continue;
                conflicts.push({
                    aId: a.id,
                    bId: b.id,
                    aTitle: a.title,
                    bTitle: b.title,
                    scope: a.scope,
                    kind,
                    score: Math.round(score * 100) / 100,
                    reason:
                        kind === 'duplicate'
                            ? `They share ${Math.round(score * 100)}% of their words: one is likely a rewritten copy of the other.`
                            : `One says “${opposite!.left}”, the other “${opposite!.right}” (${opposite!.label}) about the same thing.`,
                    suggestedMerge: suggestedMerge(a, b),
                });
            }
        }
    }
    return conflicts.sort((a, b) => b.score - a.score).slice(0, CONFLICT_LIMIT);
}

export type CleanupReason = 'duplicate' | 'stale' | 'low-value';

export interface CleanupCandidate {
    id: string;
    title: string;
    scope: string;
    uses: number;
    reasons: CleanupReason[];
    /** One line per reason, for the panel. */
    detail: string[];
}

/**
 * Which memories are worth archiving: the losing half of a duplicate pair, ones no run was given in 90 days, and ones
 * people voted harmful. Nothing is archived here: the person picks, then the bulk endpoint applies it.
 */
export function findCleanup(rows: readonly AgentMemoryRow[], now = Date.now()): CleanupCandidate[] {
    const byId = new Map<string, CleanupCandidate>();
    const add = (row: AgentMemoryRow, reason: CleanupReason, detail: string) => {
        const current = byId.get(row.id);
        if (current) {
            current.reasons.push(reason);
            current.detail.push(detail);
            return;
        }
        byId.set(row.id, { id: row.id, title: row.title, scope: row.scope, uses: row.uses, reasons: [reason], detail: [detail] });
    };
    for (const conflict of findConflicts(rows).filter((entry) => entry.kind === 'duplicate')) {
        const a = rows.find((row) => row.id === conflict.aId);
        const b = rows.find((row) => row.id === conflict.bId);
        if (!a || !b) continue;
        // Archive the weaker copy; on a tie, the older one (the newer write is the one someone meant to update).
        const [keep, drop] = a.uses !== b.uses ? (a.uses > b.uses ? [a, b] : [b, a]) : new Date(a.updatedAt) >= new Date(b.updatedAt) ? [a, b] : [b, a];
        add(drop, 'duplicate', `Near-duplicate of “${keep.title}” (${Math.round(conflict.score * 100)}% word overlap).`);
    }
    for (const row of rows) {
        const ageDays = Math.max(0, (now - new Date(row.updatedAt).getTime()) / 86_400_000);
        if (row.uses === 0 && ageDays > STALE_DAYS) add(row, 'stale', `Never given to a run and untouched for ${Math.floor(ageDays)} days.`);
        const { helpful, harmful } = memoryMeta(row.tags);
        if (harmful >= 2 && harmful > helpful) add(row, 'low-value', `Voted harmful ${harmful} times and helpful ${helpful}.`);
    }
    return [...byId.values()].sort((a, b) => b.reasons.length - a.reasons.length || a.title.localeCompare(b.title));
}

/* ── CSV ─────────────────────────────────────────────────────────────────────────────────────── */

const csvCell = (value: unknown): string => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** One row per memory, with the feedback counts and archived flag as real columns. */
export function memoriesToCsv(rows: readonly AgentMemoryRow[]): string {
    const header = ['id', 'scope', 'kind', 'title', 'body', 'tags', 'author', 'uses', 'helpful', 'harmful', 'archived', 'pinned', 'source_job_id', 'created_at', 'updated_at', 'expires_at'];
    const lines = rows.map((row) => {
        const meta = memoryMeta(row.tags);
        return [
            row.id,
            row.scope,
            row.kind,
            row.title,
            row.body,
            userTags(row.tags).join(' '),
            row.author,
            row.uses,
            meta.helpful,
            meta.harmful,
            meta.archived,
            row.pinned,
            row.sourceJobId,
            row.createdAt.toISOString(),
            row.updatedAt.toISOString(),
            row.expiresAt ? row.expiresAt.toISOString() : '',
        ]
            .map(csvCell)
            .join(',');
    });
    return [header.join(','), ...lines].join('\n');
}

export interface UserMemoryInput {
    scope: string;
    kind: string;
    title: string;
    body: string;
    tags?: string[];
    pinned?: boolean;
}

/**
 * What the platform remembers between runs: conventions, decisions and why, traps, how-tos. Agents add to it (a few per
 * run, deduplicated); people curate it. A run is given the few memories that best match its ticket.
 */
@Injectable()
export class SharedMemoryService {
    constructor(private readonly memories: AgentMemoriesRepository) {}

    scopesFor(job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>): string[] {
        return [GLOBAL_SCOPE, projectScope(job), repositoryScope(job)];
    }

    /** The memories most relevant to this text for this job. Counts a use for each, so unused ones show up in the dashboard. */
    async retrieve(job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>, text: string, limit = 5): Promise<AgentMemoryRow[]> {
        return (await this.retrieveRanked(job, text, { limit })).rows;
    }

    /**
     * The memories worth the prompt's token budget, best first: a pinned one is always offered, then lexical match, with
     * scope, recency and (lightly) what people voted weighing in. What does not fit is dropped with an explicit note.
     */
    async retrieveRanked(
        job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>,
        text: string,
        options: { limit?: number; budgetTokens?: number } = {},
    ): Promise<{ rows: AgentMemoryRow[]; omitted: number; note: string }> {
        const limit = Math.max(1, options.limit ?? 8);
        const rows = await this.memories.forScopes(this.scopesFor(job));
        const ranked = rank(
            text,
            rows.map((row) => ({
                id: row.id,
                title: row.title,
                body: row.body,
                tags: userTags(row.tags),
                boost: (row.pinned ? 1.5 : 1) * scopeBoost(row.scope) * feedbackBoost(row.tags),
                at: row.updatedAt,
                row,
            })),
            { limit },
        ).map((entry) => entry.doc.row);
        // A person pinned a memory to be seen on every run of its scope, even when the ticket's words do not match it.
        const pinned = rows.filter((row) => row.pinned).sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        const offered = [...pinned, ...ranked.filter((row) => !pinned.some((entry) => entry.id === row.id))].slice(0, limit);
        const { kept, omitted } = selectWithinBudget(offered, { budgetTokens: options.budgetTokens ?? MEMORY_TOKEN_BUDGET, tokensOf: (row) => estimateTokens(`${row.title} ${row.body}`) + 8 });
        await this.memories.bumpUses(kept.map((row) => row.id)).catch(() => undefined);
        return { rows: kept, omitted: omitted.length, note: omittedNote(omitted.length, 'memory', 'memories') };
    }

    async search(job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>, query: string, limit = 6): Promise<AgentMemoryRow[]> {
        return await this.retrieve(job, query, limit);
    }

    /**
     * Past failures and pitfalls that look like the action a run is about to take, so the runtime can warn before it.
     * Only memories that share words with the action are returned (a warning nobody's action matches is noise), ranked
     * like retrieval and bounded. No use is counted: this is a pre-emptive warning, not an offered memory.
     */
    async retrieveFailures(
        job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>,
        action: string,
        limit = 3,
    ): Promise<AgentMemoryRow[]> {
        const rows = (await this.memories.forScopes(this.scopesFor(job))).filter(isFailureMemory);
        if (!rows.length || !action.trim()) return [];
        return rank(
            action,
            rows.map((row) => ({
                id: row.id,
                title: row.title,
                body: row.body,
                tags: userTags(row.tags),
                boost: (row.pinned ? 1.3 : 1) * scopeBoost(row.scope) * feedbackBoost(row.tags),
                at: row.updatedAt,
                row,
            })),
            { limit: Math.max(1, Math.min(10, limit)) },
        ).map((entry) => entry.doc.row);
    }

    /** An agent's note. Refused beyond the per-run cap; merged into an existing memory when it says the same thing. */
    async remember(job: AgentJob, note: MemoryNote): Promise<{ stored: boolean; merged?: boolean; reason?: string; id?: string }> {
        if ((await this.memories.countFromJob(job.id)) >= MAX_MEMORIES_PER_JOB) return { stored: false, reason: `at most ${MAX_MEMORIES_PER_JOB} memories per run` };
        const scope = note.scope === 'repository' ? repositoryScope(job) : projectScope(job);
        const existing = (await this.memories.forScopes([scope])).find((row) => jaccard(tokenize(`${row.title} ${row.body}`), tokenize(`${note.title} ${note.body}`)) >= SAME);
        if (existing) {
            const meta = memoryMeta(existing.tags);
            const tags = withMemoryMeta([...new Set([...userTags(existing.tags), ...note.tags])].slice(0, 6), meta);
            const row = await this.memories.update(existing.id, { tags, body: note.body.length >= existing.body.length ? note.body : existing.body });
            return { stored: true, merged: true, id: row?.id ?? existing.id };
        }
        const row = await this.memories.create({ scope, kind: note.kind, title: note.title, body: note.body, tags: note.tags, author: 'agent', sourceJobId: job.id, pinned: false, expiresAt: null });
        return { stored: true, id: row.id };
    }

    // ------------------------------------------------------------------ people curate
    list(filter: MemoryListFilter | string = {}): Promise<AgentMemoryRow[]> {
        return this.memories.list(typeof filter === 'string' ? { scope: filter } : filter);
    }

    async create(input: UserMemoryInput, actor: string): Promise<AgentMemoryRow> {
        return await this.memories.create({
            scope: input.scope.trim() || GLOBAL_SCOPE,
            kind: (MEMORY_KINDS as readonly string[]).includes(input.kind) ? input.kind : 'fact',
            title: input.title.trim().slice(0, 120),
            body: input.body.trim().slice(0, 1500),
            tags: cleanTags(input.tags),
            author: `user:${actor}`.slice(0, 80),
            sourceJobId: null,
            pinned: Boolean(input.pinned),
            expiresAt: null,
        });
    }

    async update(id: string, input: Partial<UserMemoryInput>): Promise<AgentMemoryRow | null> {
        // Tags are rewritten wholesale, so the reserved feedback/archive tags have to be carried over explicitly.
        let tags: string[] | undefined;
        if (input.tags !== undefined) {
            const existing = await this.memories.find(id);
            if (!existing) return null;
            tags = withMemoryMeta(cleanTags(input.tags), memoryMeta(existing.tags));
        }
        return await this.memories.update(id, {
            ...(input.scope !== undefined ? { scope: input.scope.trim() || GLOBAL_SCOPE } : {}),
            ...(input.kind !== undefined && (MEMORY_KINDS as readonly string[]).includes(input.kind) ? { kind: input.kind } : {}),
            ...(input.title !== undefined ? { title: input.title.trim().slice(0, 120) } : {}),
            ...(input.body !== undefined ? { body: input.body.trim().slice(0, 1500) } : {}),
            ...(tags !== undefined ? { tags } : {}),
            ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        });
    }

    remove(id: string): Promise<boolean> {
        return this.memories.remove(id);
    }

    /** One helpful/harmful vote. Ranking uses it lightly; the counts are shown next to the memory. */
    vote(id: string, vote: 'helpful' | 'harmful'): Promise<AgentMemoryRow | null> {
        return this.memories.vote(id, vote);
    }

    /** Archive (stop offering) or restore a batch. */
    async setArchived(ids: readonly string[], archived: boolean): Promise<number> {
        return await this.memories.setArchived(ids, archived);
    }

    /** Pairs in one scope (or every scope) that say the same or the opposite thing, with the merge to apply. */
    async conflicts(scope?: string): Promise<MemoryConflict[]> {
        return findConflicts(await this.memories.list({ scope, archived: 'exclude', limit: 400 }));
    }

    /** What is worth archiving now, grouped by why. */
    async cleanup(now = Date.now()): Promise<{ candidates: CleanupCandidate[]; counts: Record<CleanupReason | 'total', number> }> {
        const candidates = findCleanup(await this.memories.list({ archived: 'exclude', limit: 400 }), now);
        const count = (reason: CleanupReason) => candidates.filter((candidate) => candidate.reasons.includes(reason)).length;
        return { candidates, counts: { duplicate: count('duplicate'), stale: count('stale'), 'low-value': count('low-value'), total: candidates.length } };
    }

    /** Every memory matching the filters, as CSV for a spreadsheet or an audit. */
    async exportCsv(filter: MemoryListFilter = {}): Promise<{ filename: string; csv: string }> {
        const rows = await this.memories.list({ ...filter, limit: Math.max(1, filter.limit ?? 1000) });
        const day = new Date().toISOString().slice(0, 10);
        return { filename: `memories-${day}.csv`, csv: memoriesToCsv(rows) };
    }
}
