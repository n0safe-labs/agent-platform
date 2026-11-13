import { BadRequestException, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { EnvironmentNote, EnvironmentRequestNote } from '@agent-platform/api-contracts';
import type { AgentEnvironmentLinkRow, AgentEnvironmentRequestRow, AgentEnvironmentRow, AgentJob, AgentTestRunRow } from '@/config/drizzle/schema';
import { KnowledgeService, type KnowledgeHitView } from '@/modules/knowledge/knowledge.service';
import { AgentEnvironmentsRepository } from '../repositories/agent-environments.repository';
import { AgentMemoriesRepository } from '../repositories/agent-memories.repository';
import { countChecks, environmentInputSchema, GLOBAL_SCOPE, isProtected, linkedHits, renderEnvironmentContext, type ParsedTestReport } from '../utils/environments';
import { projectScope, repositoryScope } from './shared-memory.service';

/** What a person sends (the schema's input side: optional fields may be missing). */
export type UserEnvironmentInput = z.input<typeof environmentInputSchema> & {
    scope: string;
    status?: 'proposed' | 'confirmed' | 'retired';
};

/**
 * The platform's knowledge of where software runs. People register and confirm environments; agents add what they find
 * (always as `proposed`) and say what they could not test for lack of one. Everything an agent writes is validated, capped, and
 * never overrides what a person confirmed.
 */
@Injectable()
export class EnvironmentsService {
    constructor(
        private readonly repository: AgentEnvironmentsRepository,
        private readonly knowledge: KnowledgeService,
        private readonly memories: AgentMemoriesRepository,
    ) {}

    scopesFor(job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>): string[] {
        return [GLOBAL_SCOPE, projectScope(job), repositoryScope(job)];
    }

    /**
     * What a run may know and reach: the organisation's, the project's and the repository's environments, and those registered
     * elsewhere that say (`appliesTo`) they also serve this project or repository.
     */
    async forJob(job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin'>): Promise<AgentEnvironmentRow[]> {
        return await this.repository.forScopes(this.scopesFor(job), [projectScope(job), repositoryScope(job)]);
    }

    /** An agent found or reached an environment. Returns what was stored, or why not. */
    async recordFromAgent(job: AgentJob, note: EnvironmentNote): Promise<{ stored: boolean; reason?: string; row?: AgentEnvironmentRow; updated?: boolean }> {
        const parsed = environmentInputSchema.safeParse({ name: note.name, kind: note.kind, baseUrl: note.baseUrl, apiUrl: note.apiUrl ?? undefined, notes: note.notes, allowWrites: false });
        if (!parsed.success) return { stored: false, reason: parsed.error.issues[0]?.message ?? 'invalid environment' };
        const scope = projectScope(job);
        const existing = await this.repository.findByName(scope, parsed.data.name);
        if (existing) {
            // A person's confirmed entry is never rewritten by an agent: it can only note that it reached it.
            if (existing.status === 'confirmed' || existing.source !== 'agent') {
                if (note.verified) await this.repository.update(existing.id, { lastVerifiedAt: new Date() });
                return { stored: false, reason: existing.baseUrl === parsed.data.baseUrl ? 'already known' : `“${existing.name}” is already registered at ${existing.baseUrl}`, row: existing };
            }
            const row = await this.repository.update(existing.id, { kind: parsed.data.kind, baseUrl: parsed.data.baseUrl, apiUrl: parsed.data.apiUrl, notes: parsed.data.notes || existing.notes, ...(note.verified ? { lastVerifiedAt: new Date() } : {}) });
            return { stored: true, updated: true, row: row ?? existing };
        }
        const row = await this.repository.insert({
            scope,
            name: parsed.data.name,
            kind: parsed.data.kind,
            baseUrl: parsed.data.baseUrl,
            apiUrl: parsed.data.apiUrl,
            notes: parsed.data.notes,
            allowWrites: false,
            status: 'proposed',
            source: 'agent',
            sourceJobId: job.id,
            lastVerifiedAt: note.verified ? new Date() : null,
        });
        return { stored: true, row };
    }

    async requestFromAgent(job: AgentJob, note: EnvironmentRequestNote): Promise<AgentEnvironmentRequestRow> {
        return await this.repository.insertRequest({ scope: projectScope(job), jobId: job.id, need: note.need, reason: note.reason });
    }

    /** The result of a test run: stored, and reflected on the environment it ran against. */
    async recordRun(job: AgentJob, report: ParsedTestReport): Promise<AgentTestRunRow> {
        const counts = countChecks(report.checks);
        const scopes = this.scopesFor(job);
        const rows = await this.repository.forScopes(scopes, [projectScope(job), repositoryScope(job)]);
        const env = report.environment ? rows.find((row) => row.name === report.environment) : undefined;
        const run = await this.repository.insertRun({ jobId: job.id, scope: projectScope(job), environmentName: report.environment, environmentId: env?.id ?? null, summary: report.summary, checks: report.checks, ...counts });
        if (env) await this.repository.update(env.id, { lastResult: counts.failed ? 'fail' : counts.passed ? 'pass' : 'unknown', lastVerifiedAt: new Date() });
        return run;
    }

    // ---------------------------------------------------------------- people
    list() {
        return this.repository.list();
    }

    async create(input: UserEnvironmentInput, actor: string): Promise<AgentEnvironmentRow> {
        const data = environmentInputSchema.parse(input);
        return await this.repository.insert({
            scope: input.scope,
            name: data.name,
            kind: data.kind,
            baseUrl: data.baseUrl,
            apiUrl: data.apiUrl,
            endpoints: data.endpoints,
            notes: data.notes,
            facts: data.facts,
            appliesTo: data.appliesTo,
            protected: data.protected,
            allowWrites: isProtected(data) ? false : data.allowWrites,
            status: input.status ?? 'confirmed',
            source: `user:${actor}`,
        });
    }

    async update(id: string, patch: Partial<Omit<UserEnvironmentInput, 'scope' | 'name'>>): Promise<AgentEnvironmentRow | null> {
        const current = await this.repository.find(id);
        if (!current) return null;
        const merged = environmentInputSchema.parse({
            name: current.name,
            kind: patch.kind ?? current.kind,
            baseUrl: patch.baseUrl ?? current.baseUrl,
            apiUrl: patch.apiUrl === undefined ? (current.apiUrl ?? undefined) : patch.apiUrl,
            endpoints: patch.endpoints ?? current.endpoints,
            notes: patch.notes ?? current.notes,
            facts: patch.facts ?? current.facts,
            appliesTo: patch.appliesTo ?? current.appliesTo,
            protected: patch.protected ?? current.protected,
            allowWrites: patch.allowWrites ?? current.allowWrites,
        });
        return await this.repository.update(id, {
            kind: merged.kind,
            baseUrl: merged.baseUrl,
            apiUrl: merged.apiUrl,
            endpoints: merged.endpoints,
            notes: merged.notes,
            facts: merged.facts,
            appliesTo: merged.appliesTo,
            protected: merged.protected,
            allowWrites: isProtected(merged) ? false : merged.allowWrites,
            ...(patch.status ? { status: patch.status } : {}),
        });
    }

    remove(id: string) {
        return this.repository.remove(id);
    }

    // ---------------------------------------------------------------- what is attached
    /** The attachments of these environments, by environment id. */
    async linksByEnvironment(ids: readonly string[]): Promise<Map<string, AgentEnvironmentLinkRow[]>> {
        const out = new Map<string, AgentEnvironmentLinkRow[]>();
        for (const link of await this.repository.linksFor(ids)) out.set(link.environmentId, [...(out.get(link.environmentId) ?? []), link]);
        return out;
    }

    /** Attach a note, a knowledge source or page, or a memory. Null when the environment does not exist; throws for input that cannot be attached. */
    async addLink(input: { environmentId: string; targetKind: 'note' | 'knowledge_source' | 'knowledge_doc' | 'memory'; targetId?: string; title?: string; body?: string }): Promise<AgentEnvironmentLinkRow | null> {
        const environment = await this.repository.find(input.environmentId);
        if (!environment) return null;
        let title = input.title?.trim() ?? '';
        let body = input.body?.trim() ?? '';
        const targetId = input.targetId?.trim() || null;
        if (input.targetKind === 'note') {
            if (!body) throw new BadRequestException('A note needs some text');
            return await this.repository.insertLink({ environmentId: environment.id, targetKind: 'note', targetId: null, title: title || 'Note', body: body.slice(0, 4000) });
        }
        if (!targetId) throw new BadRequestException('Say which knowledge source, page or memory to attach');
        if (input.targetKind === 'memory') {
            const memory = await this.memories.find(targetId);
            if (!memory) throw new BadRequestException('That memory does not exist');
            title = title || memory.title;
            body = '';
        } else if (input.targetKind === 'knowledge_doc') {
            const doc = await this.knowledge.read({ scopes: [GLOBAL_SCOPE, environment.scope, ...environment.appliesTo], docId: targetId, maxChars: 1 }).catch(() => null);
            title = title || doc?.title || 'Knowledge page';
        } else {
            title = title || 'Knowledge source';
        }
        return await this.repository.insertLink({ environmentId: environment.id, targetKind: input.targetKind, targetId, title: title.slice(0, 200), body });
    }

    removeLink(id: string) {
        return this.repository.removeLink(id);
    }

    /**
     * What the team attached to the environments a tester uses, as a block for the prompt: the notes in full (capped), the titles
     * of linked knowledge and the best few pages that match the request (searched among the linked knowledge first, else in the
     * project's), and linked memories. Best effort: a part that fails is left out, never the run.
     */
    async contextFor(job: Pick<AgentJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName' | 'codePlugin' | 'triggerRequest' | 'issueTitle'>, environments: readonly AgentEnvironmentRow[]): Promise<string> {
        const used = environments.slice(0, 12);
        if (!used.length) return '';
        const names = new Map(used.map((row) => [row.id, row.name]));
        const links = (await this.repository.linksFor([...names.keys()]).catch(() => [])).slice(0, 60);
        const scopes = this.knowledge.scopesFor(job);

        const sourceIds = new Set(links.filter((link) => link.targetKind === 'knowledge_source' && link.targetId).map((link) => link.targetId as string));
        const docs: Array<{ title: string; url: string | null }> = [];
        for (const link of links.filter((entry) => entry.targetKind === 'knowledge_doc' && entry.targetId).slice(0, 10)) {
            const doc = await this.knowledge.read({ scopes, docId: link.targetId as string, maxChars: 1 }).catch(() => null);
            docs.push({ title: doc?.title ?? link.title, url: doc?.url ?? null });
        }

        const query = [job.triggerRequest, job.issueTitle].filter(Boolean).join(' ').slice(0, 500) || used.map((row) => row.name).join(' ');
        const found: KnowledgeHitView[] = await this.knowledge.search({ scopes, query, limit: 20 }).catch(() => []);
        const hits = linkedHits(found, { sourceIds, docs });

        const memories: Array<{ environment: string; title: string; body: string }> = [];
        for (const link of links.filter((entry) => entry.targetKind === 'memory' && entry.targetId).slice(0, 10)) {
            const row = await this.memories.find(link.targetId as string).catch(() => null);
            if (row) memories.push({ environment: names.get(link.environmentId) ?? '', title: row.title, body: row.body });
        }

        return renderEnvironmentContext({
            notes: links.filter((link) => link.targetKind === 'note').map((link) => ({ environment: names.get(link.environmentId) ?? '', title: link.title, body: link.body })),
            knowledge: links.filter((link) => link.targetKind === 'knowledge_source' || link.targetKind === 'knowledge_doc').map((link) => ({ environment: names.get(link.environmentId) ?? '', kind: link.targetKind === 'knowledge_source' ? ('source' as const) : ('page' as const), title: link.title })),
            hits: hits.map((hit) => ({ title: hit.title, sourceName: hit.sourceName, url: hit.url, snippet: hit.snippet })),
            memories,
        });
    }

    requests() {
        return this.repository.listRequests();
    }

    resolveRequest(id: string, status: 'resolved' | 'declined', actor: string, environmentId?: string | null) {
        return this.repository.resolveRequest(id, { status, resolvedBy: actor, resolvedEnvironmentId: environmentId ?? null });
    }

    runs(limit = 40) {
        return this.repository.recentRuns(limit);
    }

    runsForJob(jobId: string) {
        return this.repository.runsForJob(jobId);
    }
}
