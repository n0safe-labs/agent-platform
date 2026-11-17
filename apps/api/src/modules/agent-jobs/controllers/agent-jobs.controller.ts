import { BadRequestException, Controller, ForbiddenException, Logger } from '@nestjs/common';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { Implement, implement } from '@orpc/nest';
import { isPlatform } from '@agent-platform/plugin-sdk';
import { agentJobsContract, handoffIdempotencyKey, parseModelPrices } from '@agent-platform/api-contracts';
import { EnvService } from '@/config/env/env.module';
import { actorLabel } from '@/core/auth/principal';
import { AgentJobsService } from '../services/agent-jobs.service';
import { AgentJobControlService } from '../services/agent-job-control.service';
import { AgentCheckpointsService } from '../services/agent-checkpoints.service';
import { AgentRuntimeCapabilitiesService } from '../services/agent-runtime-capabilities.service';
import { AgentRuntimeHealthService } from '@/core/agent-runtime/services/agent-runtime-health.service';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { SimilarIssuesService } from '../services/similar-issues.service';
import { adaptAgentJob, adaptAgentRepositoryConfig } from '../adapters/agent-job-adapter.service';
import { PolicyService, type WorkScope } from '../policy/policy.service';
import { BindingService } from '../services/binding.service';
import { ProjectAccessService } from '../services/project-access.service';
import { checkEligibility, providerAllowed, rolesFor } from '../policy/policy';
import type { AgentRole } from '../utils/roles';

/**
 * Agent Jobs API (FEATURE).
 *
 * Every route is an oRPC procedure declared in the contracts package. Management
 * endpoints require the admin bearer token; the GitHub webhook is a separate
 * signature-verified controller. Authentication is the global AuthGuard; the audit actor always comes
 * from the authenticated principal (never from a client-supplied header).
 */
@Controller()
export class AgentJobsController {
    private readonly logger = new Logger(AgentJobsController.name);

    constructor(
        private readonly registry: PluginRegistry,
        private readonly jobsService: AgentJobsService,
        private readonly control: AgentJobControlService,
        private readonly checkpoints: AgentCheckpointsService,
        private readonly capabilities: AgentRuntimeCapabilitiesService,
        private readonly runtimeHealth: AgentRuntimeHealthService,
        private readonly configsRepository: AgentRepositoryConfigsRepository,
        private readonly similarIssues: SimilarIssuesService,
        private readonly policies: PolicyService,
        private readonly bindings: BindingService,
        private readonly access: ProjectAccessService,
        private readonly env: EnvService,
    ) {}

    /** Marks the waiting jobs that wait for an administrator (not for an answer): one query for the whole page. */
    private async withWaiting<T extends Record<string, any>>(jobs: T[]): Promise<T[]> {
        const waiting = jobs.filter((job) => job.state === 'WAITING_FOR_INPUT').map((job) => job.id as string);
        if (!waiting.length) return jobs;
        const pending = await this.access.pendingJobIds(waiting).catch(() => new Set<string>());
        return jobs.map((job) => (pending.has(job.id) ? { ...job, waitingFor: 'access' } : job));
    }

    /** An item as its own platform writes it (`PROJ-12`, `owner/name#7`); falls back to a plain reference. */
    private readonly refOf = (job: Record<string, any>): string => {
        const scope = (job.sourceScope ?? job.repositoryFullName) as string;
        const entry = this.registry.get(job.sourcePlugin as string);
        const gateway = entry && isPlatform(entry.plugin) ? entry.plugin.workSource?.gateway : undefined;
        return gateway ? gateway.formatRef(scope, job.issueNumber as number) : `${scope}#${job.issueNumber}`;
    };

    @Implement(agentJobsContract.list)
    list() {
        return implement(agentJobsContract.list).handler(async ({ input }) => {
            const { jobs, total } = await this.jobsService.list({
                repositoryFullName: input.repositoryFullName,
                issueNumber: input.issueNumber,
                query: input.query,
                conversationId: input.conversationId,
                state: input.state,
                trigger: input.trigger,
                limit: input.limit,
                offset: input.offset,
                sortBy: input.sortBy,
                sortOrder: input.sortOrder,
            });
            // A queue read gets the scheduler's own positions, blockers and wait estimate; nothing else pays for it.
            const queue = input.state === 'QUEUED' ? await this.jobsService.queueView({ globalMax: this.env.get('AGENT_GLOBAL_MAX_CONCURRENT') }) : null;
            const places = new Map((queue?.entries ?? []).map((entry) => [entry.jobId, entry]));
            return {
                jobs: (await this.withWaiting(jobs)).map((job) => {
                    const view = adaptAgentJob(job, this.refOf);
                    const place = places.get(job.id);
                    if (!place) return view;
                    return {
                        ...view,
                        queue: {
                            position: place.position,
                            blockers: place.blockers,
                            nextAttemptAt: place.nextAttemptAt,
                            estimatedWaitMs: place.estimatedWaitMs,
                            estimatedStartAt: place.estimatedStartAt,
                        },
                    };
                }),
                total,
                limit: input.limit,
                offset: input.offset,
                hasMore: input.offset + jobs.length < total,
                ...(queue
                    ? {
                          queue: {
                              observedMedianDurationMs: queue.observedMedianDurationMs,
                              activeCount: queue.activeCount,
                              queuedCount: queue.queuedCount,
                              freeSlots: queue.freeSlots,
                              generatedAt: queue.generatedAt,
                          },
                      }
                    : {}),
            };
        });
    }

    @Implement(agentJobsContract.get)
    get() {
        return implement(agentJobsContract.get).handler(async ({ input }) => {
            const job = await this.jobsService.getJobOrThrow(input.jobId);
            const [marked] = await this.withWaiting([job]);
            return { job: adaptAgentJob(marked, this.refOf) };
        });
    }

    @Implement(agentJobsContract.children)
    children() {
        return implement(agentJobsContract.children).handler(async ({ input }) => {
            const job = await this.jobsService.getJobOrThrow(input.jobId);
            const children = await this.jobsService.listChildren(job.id);
            const parent = job.parentJobId ? await this.jobsService.getJobOrThrow(job.parentJobId).catch(() => null) : null;
            return { children: (await this.withWaiting(children)).map((child) => adaptAgentJob(child, this.refOf)), parent: parent ? adaptAgentJob((await this.withWaiting([parent]))[0], this.refOf) : null };
        });
    }

    @Implement(agentJobsContract.create)
    create() {
        return implement(agentJobsContract.create).handler(async ({ input }) => {
            const kind = input.targetType ?? 'issue';
            // The policy filters what can be assigned: the same rules the dashboard uses to build its pickers, enforced here.
            const role: AgentRole = input.role ?? (kind === 'pull_request' ? 'code_reviewer' : 'issue_solver');
            const platform = input.platform ?? (await this.registry.defaultPlatformId('work-source'));
            const { policy, result, target } = await this.policies.decide({ source: platform, scope: input.repositoryFullName }, { number: input.issueNumber, kind }, 'manual', role);
            if (!result.ok || !target) throw new ForbiddenException(result.ok ? 'There is no code repository to work in' : result.reason);
            if (input.agentProvider && input.agentProvider !== policy.agentProvider) {
                throw new ForbiddenException('The AI provider is set by the policy and the AI routing rules');
            }
            const { job, created } = await this.jobsService.createJob({
                // The code lives where the binding says (or in the platform's own repository).
                repositoryFullName: target.repository,
                sourcePlugin: platform,
                sourceScope: input.repositoryFullName,
                codePlugin: target.codePlugin,
                issueNumber: input.issueNumber,
                issueTitle: input.issueTitle ?? null,
                issueUrl: input.issueUrl ?? null,
                baseRef: input.baseRef ?? target.baseBranch ?? null,
                prompt: input.prompt ?? null,
                ownerId: actorLabel(),
                agentProvider: policy.agentProvider,
                agentModel: policy.agentModel,
                timeoutSeconds: policy.jobTimeoutSeconds,
                policySnapshot: { ...policy },
                trigger: 'manual',
                role,
                targetType: kind,
                triggerActor: actorLabel(),
                priority: input.priority,
                idempotencyKey: input.idempotencyKey ?? null,
            });
            return { job: adaptAgentJob(job, this.refOf), created };
        });
    }

    /** A policy may only name a provider that is installed and enabled, and a model that provider actually offers. */
    private async assertProvider(stored: string, model: string | null): Promise<void> {
        const id = this.registry.resolveProviderId(stored);
        let provider;
        try {
            provider = await this.registry.agentProvider(id);
        } catch {
            throw new BadRequestException(`The AI provider "${stored}" is not installed or is disabled`);
        }
        if (!model) return;
        const models = await provider.plugin.models(provider.ctx).catch(() => []);
        if (models.length && !models.some((entry) => entry.id === model)) {
            throw new BadRequestException(`The model "${model}" is not offered by ${provider.plugin.manifest.name}`);
        }
    }

    /** A repository cannot be saved with a provider or model its own allow-lists exclude. */
    private async assertWithinAllowLists(
        where: WorkScope,
        input: { agentProvider?: string; agentModel?: string | null; allowedProviders?: string[]; allowedModels?: string[] },
    ): Promise<void> {
        const current = await this.policies.repositoryPolicy(where);
        const verdict = providerAllowed(
            {
                ...current,
                agentProvider: input.agentProvider ?? current.agentProvider,
                agentModel: input.agentModel !== undefined ? input.agentModel : current.agentModel,
                allowedProviders: input.allowedProviders ?? current.allowedProviders,
                allowedModels: input.allowedModels ?? current.allowedModels,
            },
            (id) => this.registry.resolveProviderId(id),
        );
        if (verdict) throw new BadRequestException(verdict);
    }

    @Implement(agentJobsContract.assignOptions)
    assignOptions() {
        return implement(agentJobsContract.assignOptions).handler(async () => {
            const configs = (await this.configsRepository.list()).filter((config) => config.enabled);
            const rules = await this.policies.loadRules();
            const repositories = [];
            for (const config of configs) {
                // A scope whose platform is gone or switched off cannot be assigned: do not offer it.
                let platformName: string;
                try {
                    platformName = (await this.registry.workSource(config.sourcePlugin)).plugin.manifest.name;
                } catch {
                    continue;
                }
                const where = { source: config.sourcePlugin, scope: config.repositoryFullName };
                const policy = await this.policies.repositoryPolicy(where);
                const roles = { issue: rolesFor(policy, 'issue'), pull_request: rolesFor(policy, 'pull_request') };
                const kinds = (['issue', 'pull_request'] as const).filter((kind) => policy.targetKinds.includes(kind) && roles[kind].length > 0);
                // Nothing the person could hand over here: do not offer the scope at all.
                if (!kinds.length) continue;
                const resolution = await this.bindings.resolve(where.source, where.scope);
                const target = resolution.ok ? resolution.target : null;
                // What the picker shows is what a job would really use: the routing rules applied to this scope.
                const routed = await this.policies.routed(policy, { ...where, target, role: roles[kinds[0]][0], kind: kinds[0], labels: [] }, rules);
                repositories.push({
                    platform: where.source,
                    platformName,
                    repositoryFullName: where.scope,
                    codeTarget: target ? { plugin: target.codePlugin, repository: target.repository } : null,
                    kinds,
                    roles,
                    provider: routed.agentProvider,
                    model: routed.agentModel,
                });
            }
            return { repositories };
        });
    }

    @Implement(agentJobsContract.assignItems)
    assignItems() {
        return implement(agentJobsContract.assignItems).handler(async ({ input }) => {
            const platform = input.platform ?? (await this.registry.defaultPlatformId('work-source'));
            const where = { source: platform, scope: input.repositoryFullName };
            const { facet, ctx } = await this.registry.workSource(platform);
            const items = await facet.listWorkItems(ctx, input.repositoryFullName, input.kind);
            const resolved = await this.policies.forItems(where, items.map((item) => ({ number: item.number, kind: item.kind })));
            const resolution = await this.bindings.resolve(where.source, where.scope);
            const target = resolution.ok ? resolution.target : null;
            const rules = await this.policies.loadRules();
            // Most items share one provider/model: ask the registry once per combination.
            const verdicts = new Map<string, string | null>();
            const verdictFor = async (policy: Awaited<ReturnType<PolicyService['routed']>>) => {
                const key = `${policy.agentProvider}\u0000${policy.agentModel ?? ''}\u0000${policy.allowedProviders.join(',')}\u0000${policy.allowedModels.join(',')}`;
                if (!verdicts.has(key)) verdicts.set(key, await this.policies.providerVerdict(policy));
                return verdicts.get(key) ?? null;
            };
            const out = [];
            for (const [index, { body: _body, ...item }] of items.entries()) {
                const { policy, unavailable } = resolved[index];
                const projects = policy.appliedProjects.map((project) => project.title);
                const ref = facet.gateway.formatRef(where.scope, item.number);
                const refuse = (reason: string) => ({ ...item, ref, eligible: false, reason, roles: [] as AgentRole[], projects });
                if (unavailable) {
                    out.push(refuse(unavailable));
                    continue;
                }
                const decision = checkEligibility(policy, { kind: item.kind, labels: item.labels, trigger: 'manual' });
                if (!decision.ok) {
                    out.push(refuse(decision.reason));
                    continue;
                }
                if (!resolution.ok) {
                    out.push(refuse(resolution.reason));
                    continue;
                }
                const roles = rolesFor(policy, item.kind);
                const routed = await this.policies.routed(policy, { ...where, target, role: roles[0], kind: item.kind, labels: item.labels }, rules);
                const providerProblem = await verdictFor(routed);
                if (providerProblem) {
                    out.push(refuse(providerProblem));
                    continue;
                }
                out.push({ ...item, ref, eligible: true, reason: null, roles, projects });
            }
            return { items: out };
        });
    }

    @Implement(agentJobsContract.cancel)
    cancel() {
        return implement(agentJobsContract.cancel).handler(async ({ input }) => {
            const job = await this.jobsService.cancel(input.jobId, input.reason, actorLabel());
            return { job: adaptAgentJob(job, this.refOf) };
        });
    }

    @Implement(agentJobsContract.retry)
    retry() {
        return implement(agentJobsContract.retry).handler(async ({ input }) => {
            const { job } = await this.control.retry(input.jobId, actorLabel(), {
                note: input.note,
                autonomy: input.autonomy,
                resumeFromCheckpoint: input.resumeFromCheckpoint,
            });
            return { job: adaptAgentJob(job, this.refOf) };
        });
    }

    @Implement(agentJobsContract.answer)
    answer() {
        return implement(agentJobsContract.answer).handler(async ({ input }) => {
            const { job } = await this.jobsService.answer(input.jobId, input.answer ?? '', actorLabel(), input.answers);
            return { job: adaptAgentJob(job, this.refOf) };
        });
    }

    @Implement(agentJobsContract.setPriority)
    setPriority() {
        return implement(agentJobsContract.setPriority).handler(async ({ input }) => {
            const job = await this.control.setPriority(input.jobId, input.priority, actorLabel());
            return { job: adaptAgentJob(job, this.refOf) };
        });
    }

    @Implement(agentJobsContract.pause)
    pause() {
        return implement(agentJobsContract.pause).handler(async ({ input }) => {
            const job = await this.control.pause(input.jobId, input.reason, actorLabel());
            return { job: adaptAgentJob(job, this.refOf) };
        });
    }

    @Implement(agentJobsContract.resume)
    resume() {
        return implement(agentJobsContract.resume).handler(async ({ input }) => {
            const job = await this.control.resume(input.jobId, actorLabel());
            return { job: adaptAgentJob(job, this.refOf) };
        });
    }

    @Implement(agentJobsContract.steer)
    steer() {
        return implement(agentJobsContract.steer).handler(async ({ input }) => {
            const job = await this.control.steer(input.jobId, input.text, input.kind ?? 'note', actorLabel());
            return { job: adaptAgentJob(job, this.refOf) };
        });
    }

    @Implement(agentJobsContract.replay)
    replay() {
        return implement(agentJobsContract.replay).handler(async ({ input }) => {
            const { job, created } = await this.control.replay(input.jobId, actorLabel(), input.note, input.resumeFromCheckpoint);
            return { job: adaptAgentJob(job, this.refOf), created };
        });
    }

    @Implement(agentJobsContract.checkpoints)
    checkpointsList() {
        return implement(agentJobsContract.checkpoints).handler(async ({ input }) => {
            await this.jobsService.getJobOrThrow(input.jobId);
            const rows = await this.checkpoints.list(input.jobId);
            return {
                checkpoints: rows.map((row) => {
                    const state = row.state ?? {};
                    const summary = typeof state.summary === 'string' && state.summary.trim() ? state.summary : undefined;
                    const changed = Array.isArray(state.changed) ? state.changed.filter((entry): entry is string => typeof entry === 'string').slice(0, 200) : [];
                    return {
                        id: row.id,
                        jobId: row.jobId,
                        step: row.step,
                        state,
                        ...(summary ? { summary } : {}),
                        ...(changed.length ? { changedFiles: changed } : {}),
                        createdAt: new Date(row.createdAt).toISOString(),
                    };
                }),
            };
        });
    }

    @Implement(agentJobsContract.runtimeCapabilities)
    runtimeCapabilities() {
        return implement(agentJobsContract.runtimeCapabilities).handler(async () => {
            return await this.capabilities.get();
        });
    }

    @Implement(agentJobsContract.spawn)
    spawn() {
        return implement(agentJobsContract.spawn).handler(async ({ input }) => {
            const result = await this.jobsService.spawnSubAgent({
                parentJobId: input.parentJobId,
                repositoryFullName: input.repositoryFullName,
                issueNumber: input.issueNumber,
                targetType: input.targetType,
                role: input.role,
                prompt: input.prompt,
                title: input.title,
            });
            return {
                job: result.job ? adaptAgentJob(result.job, this.refOf) : null,
                spawned: result.spawned,
                reason: result.reason,
            };
        });
    }

    @Implement(agentJobsContract.handoff)
    handoff() {
        return implement(agentJobsContract.handoff).handler(async ({ input }) => {
            const job = await this.jobsService.getJobOrThrow(input.jobId);
            const failed = job.state === 'FAILED' || job.state === 'TIMED_OUT';
            const investigated = job.state === 'SUCCEEDED' && job.role === 'investigator';
            if (!failed && !investigated) throw new BadRequestException('Only a failed job or a finished investigation can be handed to a fixer');
            const summary = job.resultSummary?.trim();
            if (investigated && !summary) throw new BadRequestException('This investigation has no summary to hand off');

            const web = this.env.get('WEB_URL').replace(/\/+$/, '');
            const url = web ? `${web}/jobs/${job.id}` : null;
            const actor = actorLabel();
            const prompt = [
                'Fix the issue this job identified, in this repository, and publish a pull/merge request.',
                '',
                `Source job: ${url ?? job.id}`,
                `Repository: ${job.repositoryFullName}`,
                job.issueTitle ? `Task: ${job.issueTitle}` : null,
                `Role: ${job.role}`,
                `State: ${job.state}`,
                job.failureKind || job.failureMessage ? `Failure: ${[job.failureKind, job.failureMessage?.slice(0, 2000)].filter(Boolean).join(' — ')}` : null,
                job.branchName ? `Branch on the source job: ${job.branchName}` : null,
                job.pullRequestUrl ? `Pull request from the source job: ${job.pullRequestUrl}` : null,
                summary ? `\nWhat the source job found:\n${summary.slice(0, 4000)}` : null,
                '',
                'Read the source job and its evidence, implement the smallest correct fix, add or update tests, and run the relevant checks.',
                'Do not repeat the diagnosis: act on it. If the evidence is wrong or incomplete, say so instead of guessing.',
            ]
                .filter((line): line is string => line !== null)
                .join('\n');

            const { job: created, created: isNew } = await this.jobsService.createJob({
                repositoryFullName: job.repositoryFullName,
                sourcePlugin: job.sourcePlugin,
                sourceScope: job.sourceScope,
                codePlugin: job.codePlugin,
                issueNumber: 0,
                issueTitle: `Fix: ${job.issueTitle ?? `${job.repositoryFullName}#${job.issueNumber}`}`.slice(0, 300),
                prompt,
                ownerId: actor,
                agentProvider: job.agentProvider,
                agentModel: job.agentModel,
                policySnapshot: job.policySnapshot,
                timeoutSeconds: job.timeoutSeconds,
                trigger: 'manual',
                triggerActor: actor,
                role: 'issue_solver',
                targetType: 'task',
                target: { type: 'task', handoffFromJobId: job.id },
                parentJobId: job.id,
                idempotencyKey: handoffIdempotencyKey(job.id),
            });
            return { jobId: created.id, created: isNew };
        });
    }

    @Implement(agentJobsContract.similar)
    similar() {
        return implement(agentJobsContract.similar).handler(async ({ input }) => {
            return await this.similarIssues.findSimilar({
                platform: input.platform,
                repositoryFullName: input.repositoryFullName,
                title: input.title,
                body: input.body,
                excludeNumber: input.excludeNumber,
                limit: input.limit,
                includeScopedRepositories: input.includeScopedRepositories,
            });
        });
    }

    @Implement(agentJobsContract.events)
    events() {
        return implement(agentJobsContract.events).handler(async ({ input }) => {
            const events = await this.jobsService.getEvents(input.jobId, input.afterSeq ?? 0, input.limit, input.tail ?? false);
            const lastSeq = events.length ? events[events.length - 1].seq : (input.afterSeq ?? 0);
            return { events, lastSeq };
        });
    }

    @Implement(agentJobsContract.runtimeHealth)
    runtimeHealthCheck() {
        return implement(agentJobsContract.runtimeHealth).handler(async () => {
            return await this.runtimeHealth.getHealth();
        });
    }

    @Implement(agentJobsContract.pricing)
    pricing() {
        return implement(agentJobsContract.pricing).handler(async () => {
            const { prices, problems } = parseModelPrices(this.env.get('AGENT_MODEL_PRICES'));
            if (problems.length) this.logger.warn(`Ignoring part of AGENT_MODEL_PRICES: ${problems.join('; ')}`);
            return { currency: (this.env.get('AGENT_PRICE_CURRENCY') || 'USD').slice(0, 8), prices };
        });
    }

    @Implement(agentJobsContract.listRepositories)
    listRepositories() {
        return implement(agentJobsContract.listRepositories).handler(async () => {
            const repositories = await this.configsRepository.list();
            return { repositories: repositories.map(adaptAgentRepositoryConfig) };
        });
    }

    @Implement(agentJobsContract.upsertRepository)
    upsertRepository() {
        return implement(agentJobsContract.upsertRepository).handler(async ({ input }) => {
            const { repositoryFullName: scope, sourcePlugin: requested, ...rest } = input;
            const sourcePlugin = requested ?? (await this.registry.defaultPlatformId('work-source'));
            const where = { source: sourcePlugin, scope };
            const host = await this.registry.workSource(sourcePlugin).catch(() => {
                throw new BadRequestException(`“${sourcePlugin}” is not an enabled source of work`);
            });
            // Once a bot exists, only scopes it can actually reach may be configured (no typos, no strangers).
            const hostStatus = await host.plugin.status(host.ctx);
            const known = await host.facet.listScopes(host.ctx).catch(() => []);
            const hasBot = Boolean(hostStatus.bot) && known.length > 0;
            if (hasBot && !known.some((entry) => entry.id.toLowerCase() === scope.toLowerCase())) {
                throw new BadRequestException(`${scope} is not accessible to the bot on ${host.plugin.manifest.name}. Install it there first.`);
            }
            if (rest.agentProvider !== undefined) await this.assertProvider(rest.agentProvider, rest.agentModel ?? null);
            await this.assertWithinAllowLists(where, rest);
            const repository = await this.configsRepository.upsert(sourcePlugin, scope, rest);
            // Make the bot's labels exist so "apply the label" works immediately. Never fails the save.
            if (hasBot && repository.enabled && host.facet.ensureLabels) {
                await host.facet.ensureLabels(host.ctx, scope).catch((error) =>
                    this.logger.warn(`Could not create bot labels in ${scope}: ${sanitizeError(error)}`),
                );
            }
            return { repository: adaptAgentRepositoryConfig(repository) };
        });
    }
}
