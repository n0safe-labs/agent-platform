import { Injectable } from '@nestjs/common';
import { cleanTags, MAX_MEMORIES_PER_JOB, MEMORY_KINDS, type MemoryNote } from '@agent-platform/api-contracts';
import type { AgentJob } from '@/config/drizzle/schema';
import { AgentMemoriesRepository } from '../repositories/agent-memories.repository';
import type { AgentMemoryRow } from '@/config/drizzle/schema';
import { rank } from '../utils/retrieval';
import { jaccard, tokenize } from '../utils/similarity';

/** The scope names. `global` is only ever written by people. */
export const GLOBAL_SCOPE = 'global';
export const projectScope = (job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>) => `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;
export const repositoryScope = (job: Pick<AgentJob, 'codePlugin' | 'repositoryFullName'>) => `repo:${job.codePlugin}:${job.repositoryFullName}`;

/** A new memory that says nearly the same as an existing one updates it instead of piling up. */
const SAME = 0.8;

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
        const rows = await this.memories.forScopes(this.scopesFor(job));
        const found = rank(
            text,
            rows.map((row) => ({ id: row.id, title: row.title, body: row.body, tags: row.tags, boost: row.pinned ? 1.5 : 1, at: row.updatedAt, row })),
            { limit },
        ).map((entry) => entry.doc.row);
        await this.memories.bumpUses(found.map((row) => row.id)).catch(() => undefined);
        return found;
    }

    async search(job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>, query: string, limit = 6): Promise<AgentMemoryRow[]> {
        return await this.retrieve(job, query, limit);
    }

    /** An agent's note. Refused beyond the per-run cap; merged into an existing memory when it says the same thing. */
    async remember(job: AgentJob, note: MemoryNote): Promise<{ stored: boolean; merged?: boolean; reason?: string; id?: string }> {
        if ((await this.memories.countFromJob(job.id)) >= MAX_MEMORIES_PER_JOB) return { stored: false, reason: `at most ${MAX_MEMORIES_PER_JOB} memories per run` };
        const scope = note.scope === 'repository' ? repositoryScope(job) : projectScope(job);
        const existing = (await this.memories.forScopes([scope])).find((row) => jaccard(tokenize(`${row.title} ${row.body}`), tokenize(`${note.title} ${note.body}`)) >= SAME);
        if (existing) {
            const row = await this.memories.update(existing.id, { tags: [...new Set([...existing.tags, ...note.tags])].slice(0, 6), body: note.body.length >= existing.body.length ? note.body : existing.body });
            return { stored: true, merged: true, id: row?.id ?? existing.id };
        }
        const row = await this.memories.create({ scope, kind: note.kind, title: note.title, body: note.body, tags: note.tags, author: 'agent', sourceJobId: job.id, pinned: false, expiresAt: null });
        return { stored: true, id: row.id };
    }

    // ------------------------------------------------------------------ people curate
    list(scope?: string): Promise<AgentMemoryRow[]> {
        return this.memories.list({ scope });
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
        return await this.memories.update(id, {
            ...(input.scope !== undefined ? { scope: input.scope.trim() || GLOBAL_SCOPE } : {}),
            ...(input.kind !== undefined && (MEMORY_KINDS as readonly string[]).includes(input.kind) ? { kind: input.kind } : {}),
            ...(input.title !== undefined ? { title: input.title.trim().slice(0, 120) } : {}),
            ...(input.body !== undefined ? { body: input.body.trim().slice(0, 1500) } : {}),
            ...(input.tags !== undefined ? { tags: cleanTags(input.tags) } : {}),
            ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        });
    }

    remove(id: string): Promise<boolean> {
        return this.memories.remove(id);
    }
}
