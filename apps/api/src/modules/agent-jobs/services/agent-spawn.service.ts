import { Injectable, Logger, Optional } from '@nestjs/common';
import { redactSecrets, sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import type { AgentRepositoryConfig } from '../repositories/agent-repository-configs.repository';
import { isInScope } from '../utils/scope';
import { parseSpawnRequests } from '../utils/spawn-requests';
import { AgentJobEventsService } from './agent-job-events.service';
import { AgentJobsService } from './agent-jobs.service';
import { WorkGateways } from './repository-gateway';
import { FollowUpService } from './follow-up.service';
import { PlatformLinksService } from './platform-links.service';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { budgetPool, budgetShortfall, childBudgetOf, perChildBudget, remainingBudget, reserveBudget } from '../orchestration/spawn-budget';

export interface SpawnOutcome {
    requested: number;
    issuesCreated: number;
    subAgentsSpawned: number;
    refused: Array<{ title: string; reason: string }>;
}

/**
 * Executes the agent's sub-agent / issue requests on its behalf. Every request is
 * untrusted input: it is checked against the repository policy and scope, capped
 * by `maxSubAgents`, redacted, and fully audited through job events.
 */
@Injectable()
export class AgentSpawnService {
    private readonly logger = new Logger(AgentSpawnService.name);

    constructor(
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
        private readonly work: WorkGateways,
        @Optional() private readonly links?: PlatformLinksService,
        @Optional() private readonly followUp?: FollowUpService,
        @Optional() private readonly flags?: AgentJobsRepository,
    ) {}

    async process(job: AgentJob, config: AgentRepositoryConfig | null, agentOutput: string | null): Promise<SpawnOutcome> {
        const outcome: SpawnOutcome = { requested: 0, issuesCreated: 0, subAgentsSpawned: 0, refused: [] };
        const { requests, problems } = parseSpawnRequests(agentOutput);
        outcome.requested = requests.length;

        for (const problem of problems) {
            await this.events.record(job.id, 'agent.spawn_ignored', { level: 'warn', message: problem });
        }
        if (requests.length === 0) return outcome;

        const refuse = async (title: string, reason: string) => {
            outcome.refused.push({ title, reason });
            await this.events.record(job.id, 'agent.spawn_refused', {
                level: 'warn',
                message: `Refused "${title.slice(0, 80)}": ${reason}`,
            });
        };

        // Follow-up issues are created where the request came from: the job's own work scope (and the extra scopes the policy allows).
        const jobScope = job.sourceScope ?? job.repositoryFullName;
        const scope = { primary: jobScope, allowed: config?.scopeRepositories ?? [] };
        // Capacity is checked BEFORE any GitHub write so a refused sub-agent never leaves an orphan issue.
        const existingChildren = await this.jobs.listChildren(job.id);
        let capacity = Math.max(0, (config?.maxSubAgents ?? 0) - existingChildren.length);
        // Every child carries its own bound; a parent may not reserve one its remaining pool cannot cover.
        const pool = budgetPool(job.policySnapshot, config);
        const childBudget = perChildBudget(pool, config?.maxSubAgents ?? Math.max(1, existingChildren.length + requests.length));
        let budgetLeft = remainingBudget(pool, existingChildren.map(childBudgetOf));
        for (const request of requests) {
            const repository = request.repository ?? jobScope;
            const platform = request.platform ?? job.sourcePlugin;
            if (!config?.createSubAgents || !config.createIssues) {
                await refuse(request.title, 'issue/sub-agent creation is disabled for this repository');
                continue;
            }
            // The project's own scopes, or a target another platform's link allows for sub-issues. Nothing else.
            const own = platform === job.sourcePlugin && isInScope(scope, repository);
            const link = own ? null : await this.links?.allows({ sourcePlugin: job.sourcePlugin, scope: jobScope, role: job.role, kind: job.targetType }, 'sub-issues', { platform, scope: repository });
            if (!own && !link) {
                await refuse(request.title, platform === job.sourcePlugin ? `repository "${repository}" is outside the agent scope` : `no platform link lets this project create issues in ${platform}:${repository}`);
                continue;
            }

            if (capacity <= 0) {
                await refuse(request.title, `sub-agent limit (${config.maxSubAgents}) reached`);
                continue;
            }
            const shortfall = budgetShortfall(budgetLeft, childBudget);
            if (shortfall) {
                await refuse(request.title, `sub-agent budget exceeded: ${shortfall}`);
                continue;
            }

            try {
                const gateway = this.work.for(platform);
                // The installation hint belongs to the project's own platform only.
                const issue = await gateway.createIssue(
                    repository,
                    {
                        title: redactSecrets(request.title),
                        body: `${redactSecrets(request.body)}\n\n_Created by agent job \`${job.id}\` (from ${this.work.for(job.sourcePlugin).formatRef(jobScope, job.issueNumber)})._`,
                    },
                    platform === job.sourcePlugin ? config.useInstallationId : undefined,
                );
                outcome.issuesCreated += 1;
                await this.events.record(job.id, 'agent.issue_created', {
                    message: `Created ${gateway.formatRef(repository, issue.number)}${platform === job.sourcePlugin ? '' : ` on ${platform}`}`,
                    payload: { platform, repository, number: issue.number, url: issue.url, viaLink: link?.name ?? null },
                });

                const spawned = await this.jobs.spawnSubAgent({
                    parentJobId: job.id,
                    sourcePlugin: platform,
                    viaLink: Boolean(link),
                    repositoryFullName: repository,
                    issueNumber: issue.number,
                    role: request.role,
                    title: request.title,
                });
                if (spawned.spawned && spawned.job) {
                    outcome.subAgentsSpawned += 1;
                    capacity -= 1;
                    budgetLeft = reserveBudget(budgetLeft, childBudget);
                    // Persist the contract on the child itself: budgets survive restarts and feed orphan detection.
                    if (this.flags) {
                        await this.flags
                            .patch(spawned.job.id, {
                                policySnapshot: { ...(spawned.job.policySnapshot ?? {}), spawnBudget: childBudget },
                            })
                            .catch((error: unknown) => this.logger.warn(`Could not persist the spawn budget of ${spawned.job?.id}: ${sanitizeError(error)}`));
                    }
                    await this.events.record(job.id, 'agent.spawn_budget', {
                        message: `Sub-agent ${spawned.job.id}: ${childBudget.maxSteps} steps, ${childBudget.maxMinutes} min, ${childBudget.maxCostUsd === null ? 'unpriced' : `$${childBudget.maxCostUsd}`}`,
                        payload: { childJobId: spawned.job.id, ...childBudget },
                    });
                } else await refuse(request.title, spawned.reason ?? 'sub-agent not spawned');
            } catch (error) {
                this.logger.warn(`Spawn request failed for job ${job.id}: ${sanitizeError(error)}`);
                await refuse(request.title, `failed: ${sanitizeError(error)}`);
            }
        }
        // The parent's thread now lists its sub-tasks (and follows them as they move).
        if (outcome.subAgentsSpawned > 0) void this.followUp?.childrenReport(job.id);
        return outcome;
    }
}
