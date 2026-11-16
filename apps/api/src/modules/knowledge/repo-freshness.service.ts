import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { AgentKnowledgeSourceRow } from '@/config/drizzle/schema';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { BindingService } from '@/modules/agent-jobs/services/binding.service';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeRepository } from './repositories/knowledge.repository';
import { PROJECT_NOTES_NAME } from './utils/notes';

export type FreshnessStatus = 'fresh' | 'stale' | 'unknown';

export interface KnowledgeFreshnessView {
    project: string;
    repository: string | null;
    status: FreshnessStatus;
    /** The commit the profile was learned from; null when it was never recorded (or could not be read). */
    learnedSha: string | null;
    learnedAt: string | null;
    /** Current HEAD of the repository; null when the code host could not say. */
    headSha: string | null;
    /** Commits between the learned sha and HEAD; null when stale beyond the window (or HEAD is unknown). */
    commitsBehind: number | null;
    checkedAt: string;
}

/** How far back a HEAD lookup looks. A learned sha outside this window is stale with an unknown count. */
export const FRESHNESS_WINDOW = 100;
/** Key (and JSON string, because source configs only hold scalars) of the learned revision on the project notes source. */
export const LEARNED_REVISION_KEY = 'learnedRevision';

interface LearnedRevision {
    repository: string;
    sha: string | null;
    at: string;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Compare a profile's learned commit with the repository's current HEAD. Pure, so the comparison is testable without a
 * code host: `headShas` is the newest commits (bounded), newest first.
 */
export function compareFreshness(learnedSha: string | null, headShas: readonly string[] | null): { status: FreshnessStatus; commitsBehind: number | null } {
    const learned = learnedSha?.trim().toLowerCase();
    if (!learned || !headShas?.length) return { status: 'unknown', commitsBehind: null };
    const index = headShas.findIndex((sha) => sha.trim().toLowerCase() === learned);
    if (index === 0) return { status: 'fresh', commitsBehind: 0 };
    if (index > 0) return { status: 'stale', commitsBehind: index };
    // Older than the window: certainly not HEAD, but how far behind is not worth another request.
    return { status: 'stale', commitsBehind: null };
}

/**
 * The learned revision of a project's repository profile: recorded when onboarding starts, compared with HEAD on
 * demand. The record lives on the project's notes source so it travels with the knowledge it describes (no migration).
 */
@Injectable()
export class RepoFreshnessService {
    private readonly logger = new Logger(RepoFreshnessService.name);

    constructor(
        private readonly repo: KnowledgeRepository,
        private readonly knowledge: KnowledgeService,
        private readonly registry: PluginRegistry,
        private readonly moduleRef: ModuleRef,
    ) {}

    private async binding(): Promise<BindingService> {
        return this.moduleRef.get(BindingService, { strict: false });
    }

    /** The project's code repository and code platform, or null when it has none. */
    async targetOf(project: string): Promise<{ repository: string; codePlugin: string | null } | null> {
        const separator = project.indexOf(':');
        if (separator <= 0) return null;
        try {
            const resolved = await (await this.binding()).resolve(project.slice(0, separator), project.slice(separator + 1));
            return resolved.ok ? { repository: resolved.target.repository, codePlugin: resolved.target.codePlugin } : null;
        } catch {
            return null;
        }
    }

    private parse(source: AgentKnowledgeSourceRow | null | undefined, repository: string): LearnedRevision | null {
        const raw = source?.config?.[LEARNED_REVISION_KEY];
        if (typeof raw !== 'string') return null;
        try {
            const parsed = JSON.parse(raw) as Partial<LearnedRevision>;
            if (typeof parsed.repository !== 'string' || !same(parsed.repository, repository)) return null;
            return {
                repository: parsed.repository,
                sha: typeof parsed.sha === 'string' && parsed.sha.trim() ? parsed.sha.trim() : null,
                at: typeof parsed.at === 'string' && parsed.at ? parsed.at : new Date(0).toISOString(),
            };
        } catch {
            return null;
        }
    }

    /** The stored learned revision of a repository, or null when none was recorded (or it belongs to another repository). */
    async learned(project: string, repository: string): Promise<LearnedRevision | null> {
        try {
            const source = await this.repo.findSourceByName(project, PROJECT_NOTES_NAME, 'text');
            return this.parse(source, repository);
        } catch (error) {
            this.logger.debug(`Could not read the learned revision of ${project}: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /** Record the repository HEAD (and when) as the revision onboarding is learning from. Never throws. */
    async recordLearned(input: { project: string; repository: string; codePlugin: string | null; now?: Date }): Promise<void> {
        try {
            const source = await this.knowledge.ensureProjectNotes(input.project);
            const sha = await this.headSha(input.codePlugin, input.repository);
            const revision: LearnedRevision = { repository: input.repository, sha, at: (input.now ?? new Date()).toISOString() };
            await this.repo.updateSource(source.id, { config: { ...source.config, [LEARNED_REVISION_KEY]: JSON.stringify(revision) } });
        } catch (error) {
            this.logger.warn(`Could not record the learned revision of ${input.repository}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private async headCommits(codePlugin: string | null, repository: string): Promise<string[] | null> {
        if (!codePlugin) return null;
        try {
            const insight = (await this.registry.codeHost(codePlugin)).facet.gateway.insight;
            if (!insight) return null;
            const commits = await insight.listCommits({ repository, limit: FRESHNESS_WINDOW });
            return commits.map((commit) => commit.sha);
        } catch (error) {
            this.logger.debug(`Could not read HEAD of ${repository}: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    private async headSha(codePlugin: string | null, repository: string): Promise<string | null> {
        return (await this.headCommits(codePlugin, repository))?.[0] ?? null;
    }

    /** Compare the stored revision with current HEAD. Unknown when either side cannot be read. */
    async freshness(input: { project: string; repository: string; codePlugin: string | null }): Promise<KnowledgeFreshnessView> {
        const learned = await this.learned(input.project, input.repository);
        const headShas = await this.headCommits(input.codePlugin, input.repository);
        const compared = learned ? compareFreshness(learned.sha, headShas) : { status: 'unknown' as const, commitsBehind: null };
        return {
            project: input.project,
            repository: input.repository,
            status: compared.status,
            learnedSha: learned?.sha ?? null,
            learnedAt: learned?.at ?? null,
            headSha: headShas?.[0] ?? null,
            commitsBehind: compared.commitsBehind,
            checkedAt: new Date().toISOString(),
        };
    }

    /** Freshness of a project by its scope: resolves the bound repository first. */
    async freshnessOf(project: string): Promise<KnowledgeFreshnessView> {
        const target = await this.targetOf(project);
        if (!target) {
            return { project, repository: null, status: 'unknown', learnedSha: null, learnedAt: null, headSha: null, commitsBehind: null, checkedAt: new Date().toISOString() };
        }
        return await this.freshness({ project, repository: target.repository, codePlugin: target.codePlugin });
    }
}
