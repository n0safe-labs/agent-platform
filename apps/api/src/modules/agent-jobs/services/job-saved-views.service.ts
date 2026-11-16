import { randomUUID } from 'node:crypto';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import { jobSavedViewSchema } from '@agent-platform/api-contracts';
import type { AgentPlatformSettingRow } from '@/config/drizzle/schema';
import { JobSavedViewsRepository } from '../repositories/job-saved-views.repository';

export type JobSavedView = z.infer<typeof jobSavedViewSchema>;

export interface JobSavedViewInput {
    name?: string | undefined;
    shared?: boolean | undefined;
    state?: string | undefined;
    repository?: string | undefined;
    query?: string | undefined;
    role?: string | undefined;
    sort?: 'createdAt' | 'updatedAt' | undefined;
}

const MAX_VIEWS = 200;
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const name = (value: unknown): string => text(value, 60);

/** A stored document is untrusted JSON: keep only the fields a view has, and drop anything without a name or owner. */
function parse(row: AgentPlatformSettingRow): JobSavedView | null {
    const raw = typeof row.value === 'string' ? row.value : JSON.stringify(row.value);
    let document: unknown;
    try {
        document = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!document || typeof document !== 'object') return null;
    const entry = document as Record<string, unknown>;
    const id = text(entry.id, 80);
    const viewName = name(entry.name);
    const owner = text(entry.owner, 120);
    if (!id || !viewName || !owner) return null;
    return {
        id,
        name: viewName,
        owner,
        shared: entry.shared === true,
        state: text(entry.state, 40),
        repository: text(entry.repository, 200),
        query: text(entry.query, 120),
        role: text(entry.role, 40),
        sort: entry.sort === 'updatedAt' ? 'updatedAt' : 'createdAt',
        createdAt: text(entry.createdAt, 40) || row.updatedAt.toISOString(),
        updatedAt: text(entry.updatedAt, 40) || row.updatedAt.toISOString(),
    };
}

const filtersOf = (input: JobSavedViewInput) => ({
    state: text(input.state, 40),
    repository: text(input.repository, 200),
    query: text(input.query, 120),
    role: text(input.role, 40),
    sort: input.sort === 'updatedAt' ? ('updatedAt' as const) : ('createdAt' as const),
});

/** Saved job views: shared ones are readable by every member, private ones only by their owner; only the owner or an administrator changes one. */
@Injectable()
export class JobSavedViewsService {
    constructor(private readonly repository: JobSavedViewsRepository) {}

    private async rows(): Promise<Array<{ view: JobSavedView; row: AgentPlatformSettingRow }>> {
        return (await this.repository.list()).flatMap((row) => {
            const view = parse(row);
            return view ? [{ view, row }] : [];
        });
    }

    async list(actor: string, isAdmin: boolean): Promise<JobSavedView[]> {
        return (await this.rows())
            .map(({ view }) => view)
            .filter((view) => isAdmin || view.shared || view.owner === actor)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, MAX_VIEWS);
    }

    async create(input: JobSavedViewInput, actor: string): Promise<JobSavedView> {
        const viewName = name(input.name);
        if (!viewName) throw new NotFoundException('A saved view needs a name');
        const now = new Date().toISOString();
        const id = randomUUID();
        const view: JobSavedView = { id, name: viewName, owner: actor, shared: input.shared === true, ...filtersOf(input), createdAt: now, updatedAt: now };
        const row = await this.repository.upsert(id, JSON.stringify(view), actor);
        return parse(row) ?? view;
    }

    async update(id: string, input: JobSavedViewInput, actor: string, isAdmin: boolean): Promise<JobSavedView> {
        const existing = (await this.rows()).find((entry) => entry.view.id === id)?.view;
        if (!existing) throw new NotFoundException('Saved view not found');
        if (!isAdmin && existing.owner !== actor) throw new ForbiddenException('Only the owner or an administrator can change this view');
        const nextName = name(input.name) || existing.name;
        const next: JobSavedView = {
            ...existing,
            name: nextName,
            shared: input.shared ?? existing.shared,
            ...filtersOf({
                state: input.state ?? existing.state,
                repository: input.repository ?? existing.repository,
                query: input.query ?? existing.query,
                role: input.role ?? existing.role,
                sort: input.sort ?? existing.sort,
            }),
            updatedAt: new Date().toISOString(),
        };
        const row = await this.repository.upsert(id, JSON.stringify(next), actor);
        return parse(row) ?? next;
    }

    async remove(id: string, actor: string, isAdmin: boolean): Promise<boolean> {
        const existing = (await this.rows()).find((entry) => entry.view.id === id)?.view;
        if (!existing) return false;
        if (!isAdmin && existing.owner !== actor) throw new ForbiddenException('Only the owner or an administrator can delete this view');
        return await this.repository.remove(id);
    }
}
