import { Injectable, Logger } from '@nestjs/common';
import { provides } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { findSimilarIssues } from '../utils/similarity';

export interface SimilarIssuesInput {
    /** Platform plugin the repository/project belongs to; defaults to the primary platform. */
    platform?: string;
    repositoryFullName: string;
    title: string;
    body?: string;
    excludeNumber?: number;
    limit?: number;
    includeScopedRepositories?: boolean;
}

/**
 * Detects similar/duplicate issues across the target repository (and the
 * configured scope repositories) using lexical similarity. Reads through the active
 * code-host plugin (no per-repository credentials to configure).
 */
@Injectable()
export class SimilarIssuesService {
    private readonly logger = new Logger(SimilarIssuesService.name);

    constructor(
        private readonly registry: PluginRegistry,
        private readonly configsRepository: AgentRepositoryConfigsRepository,
    ) {}

    async findSimilar(input: SimilarIssuesInput) {
        const platform = input.platform ?? (await this.registry.defaultPlatformId('work-source').catch(() => 'github'));
        const config = await this.configsRepository.findByScope(platform, input.repositoryFullName);
        let host;
        try {
            host = await this.registry.workSource(platform);
        } catch {
            // No code host available: the API still answers, with no candidates.
            return { similar: [], scanned: 0 };
        }

        const repositories = [
            input.repositoryFullName,
            // `scopeRepositories` are CODE repositories. They are only work scopes too when the work-source platform is the
            // same one (a GitHub repository); asking Jira for "acme/app" would be a nonsense project key.
            ...(input.includeScopedRepositories && provides(host.plugin, 'code-host') ? (config?.scopeRepositories ?? []) : []),
        ];

        const candidates: Array<{ number: number; title: string; body: string; repositoryFullName: string; state: string }> = [];
        for (const repository of repositories) {
            try {
                const issues = await host.facet.listWorkItems(host.ctx, repository, 'issue');
                for (const issue of issues) {
                    candidates.push({ number: issue.number, title: issue.title, body: issue.body ?? '', state: 'open', repositoryFullName: repository });
                }
            } catch (error) {
                this.logger.warn(`Similar-issue scan skipped ${repository}: ${sanitizeError(error)}`);
            }
        }

        const similar = findSimilarIssues(
            { number: input.excludeNumber ?? 0, title: input.title, body: input.body ?? '' },
            candidates,
            0.15,
            input.limit ?? 10,
        ).map((issue) => ({
            number: issue.number,
            title: issue.title,
            repositoryFullName: issue.repositoryFullName ?? input.repositoryFullName,
            state: issue.state,
            score: Number(issue.score.toFixed(3)),
        }));

        return { similar, scanned: candidates.length };
    }
}
