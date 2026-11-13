import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { provides, type PlatformPlugin, type PluginContext, type ResolvedUrl } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import type { AgentJob } from '@/config/drizzle/schema';
import { PolicyService } from '../policy/policy.service';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import type { AgentRole } from '../utils/roles';
import {
    checkoutRef,
    jobTargetColumn,
    jobTargetType,
    jobTitle,
    parseReviewTarget,
    requestText,
    targetNumber,
    type ConcreteReviewTarget,
    type ReviewMode,
    type ReviewRequestOptions,
    type ReviewTarget,
} from '../utils/review-target';
import { platformForHost, resolveTargetUrl, splitRepositoryRef, webBasesOf } from '../utils/target-url';
import { AgentJobsService } from './agent-jobs.service';
import { BindingService } from './binding.service';

/**
 * What to review, test or investigate. Nothing here is tied to one integration: `target` can be a link from any host, a
 * repository, a pasted patch or document, or nothing at all (`task`: the `instruction` is the work). Where it runs is a work
 * `scope` (a project) or just a `repository` (`owner/name`, or `<code platform>:owner/name`).
 */
export interface ReviewRequest {
    platform?: string;
    scope?: string;
    repository?: string;
    target: ReviewTarget;
    mode: 'review' | 'test' | 'investigate';
    instruction?: string;
    environment?: string;
    focus?: string;
    reportTo?: number;
}

interface Resolved {
    target: ConcreteReviewTarget;
    platform?: string;
    scope?: string;
    /** `owner/name`, or `<code platform>:owner/name`. */
    repository?: string;
}

/**
 * Starts a review, a test run or an investigation of something other than a webhook-delivered pull request: a ticket, a link, a
 * release, a range or list of commits, a repository, a patch, a document, or a plain question. It goes through the same policy as
 * any job (the project must allow reviews, the AI routing applies), then becomes an ordinary job whose `target` tells the worker
 * what to fetch and what to compare.
 */
@Injectable()
export class ReviewsService {
    constructor(
        private readonly registry: PluginRegistry,
        private readonly policies: PolicyService,
        private readonly jobs: AgentJobsService,
        private readonly jobsRepository: AgentJobsRepository,
        private readonly bindings: BindingService,
    ) {}

    /** review: a code review (a triage for a ticket); test: a tester; investigate: an investigator. */
    roleFor(target: ReviewTarget, mode: ReviewMode): AgentRole {
        if (mode === 'test') return 'qa_tester';
        if (mode === 'investigate') return 'investigator';
        return target.type === 'ticket' ? 'issue_triage' : 'code_reviewer';
    }

    /** Enabled platforms that can host code, with their settings (the web addresses their pages live on). */
    private async codeHostPlatforms(): Promise<Array<{ id: string; ctx: PluginContext }>> {
        return (await this.registry.enabledWith('code-host')).map(({ plugin, ctx }) => ({ id: plugin.manifest.id, ctx }));
    }

    /**
     * A link into a concrete target. Enabled platforms are asked first (their optional `resolveUrl`, so a plugin for any host can own
     * its links); then the generic recogniser of pull request, issue, commit, release and compare links, matched to the enabled
     * platform serving that host; otherwise the request is refused, saying what was understood.
     */
    async resolveTarget(input: ReviewRequest): Promise<Resolved> {
        const { target } = input;
        if (target.type !== 'url') return { target };
        const url = target.url;

        const platforms: PlatformPlugin[] = [];
        for (const { plugin } of this.registry.platforms()) if (await this.registry.isEnabled(plugin.manifest.id)) platforms.push(plugin);
        for (const plugin of platforms) {
            if (!plugin.resolveUrl) continue;
            let owned: ResolvedUrl | null = null;
            try {
                owned = await plugin.resolveUrl(await this.registry.context(plugin.manifest.id), url);
            } catch {
                // A platform that cannot read the link just does not claim it.
            }
            if (!owned) continue;
            const concrete = this.fromPlatform(owned);
            if (!concrete) throw new BadRequestException(`“${plugin.manifest.name}” recognised the link but described it in a way that cannot be reviewed`);
            return { target: concrete, platform: plugin.manifest.id, scope: owned.scope, ...(owned.repository ? { repository: owned.repository } : {}) };
        }

        const understood = resolveTargetUrl(url);
        if (!understood.ok) throw new BadRequestException(understood.message);
        const hosts = (await this.codeHostPlatforms()).map(({ id, ctx }) => ({ id, webBases: webBasesOf(id, ctx.config) }));
        const platform = platformForHost(understood.host, hosts);
        if (!platform) {
            throw new BadRequestException(`Understood ${understood.understood}, but none of the enabled platforms serves ${understood.host}. Enable the platform for that host, or give the project and repository yourself.`);
        }
        return { target: understood.target, repository: `${platform}:${understood.repository}` };
    }

    /** What a platform plugin's `resolveUrl` returned, as a target; null when it does not hold together. */
    private fromPlatform(owned: ResolvedUrl): ConcreteReviewTarget | null {
        const { target } = owned;
        const candidate =
            target.type === 'repository'
                ? { type: 'repository', ...(target.ref ? { ref: target.ref } : {}), paths: [] }
                : target.type === 'release'
                  ? { type: 'release', tag: target.tag }
                  : target.type === 'range'
                    ? { type: 'range', base: target.base, head: target.head }
                    : target.type === 'commits'
                      ? { type: 'commits', shas: target.shas }
                      : { type: target.type, number: target.number };
        const parsed = parseReviewTarget(candidate);
        return parsed && parsed.type !== 'url' ? parsed : null;
    }

    /** The platform and work scope a request is about: given, or the one bound to the repository, or the repository itself. */
    private async locate(input: { platform?: string; scope?: string; repository?: string }): Promise<{ platform: string; scope: string }> {
        const scope = input.scope?.trim();
        if (scope) return { platform: input.platform ?? (await this.registry.defaultPlatformId('work-source')), scope };
        if (!input.repository?.trim()) throw new BadRequestException('Give a project (scope) or a repository');

        const codeHosts = (await this.registry.enabledWith('code-host')).map(({ plugin }) => plugin.manifest.id);
        const ref = splitRepositoryRef(input.repository, codeHosts);
        if (!ref) throw new BadRequestException(`“${input.repository.slice(0, 100)}” is not a repository: write owner/name, or <platform>:owner/name to pick the code platform`);

        const wanted = ref.repository.toLowerCase();
        const bound = (await this.bindings.list()).filter(
            (row) => row.enabled && row.codeRepository.toLowerCase() === wanted && (!ref.codePlugin || row.codePlugin === ref.codePlugin) && (!input.platform || row.sourcePlugin === input.platform),
        );
        if (bound.length) return { platform: bound[0].sourcePlugin, scope: bound[0].sourceScope };

        // No project is bound to it: on a platform that is both a source of work and a code host, the repository is its own scope.
        const own = (await this.registry.enabledWith('work-source')).map(({ plugin }) => plugin).filter((plugin) => provides(plugin, 'code-host'));
        const candidates = own.filter((plugin) => (!ref.codePlugin || plugin.manifest.id === ref.codePlugin) && (!input.platform || plugin.manifest.id === input.platform));
        if (candidates.length === 1) return { platform: candidates[0].manifest.id, scope: ref.repository };
        if (candidates.length > 1) throw new BadRequestException(`More than one platform could host ${ref.repository}: write ${candidates.map((plugin) => `${plugin.manifest.id}:${ref.repository}`).join(' or ')}`);
        throw new BadRequestException(`No project is bound to ${ref.repository}${ref.codePlugin ? ` on ${ref.codePlugin}` : ''} and no enabled platform serves it by itself: bind a project to it, or give the project (scope)`);
    }

    async request(input: ReviewRequest, actor: string): Promise<{ job: AgentJob; created: boolean }> {
        const resolved = await this.resolveTarget(input);
        const { target } = resolved;
        const mode: ReviewMode = input.mode;
        const options: ReviewRequestOptions = {
            mode,
            instruction: input.instruction?.trim() || null,
            environment: input.environment?.trim() || null,
            focus: input.focus?.trim() || null,
            reportTo: input.reportTo ?? null,
        };
        const { platform, scope } = await this.locate({
            platform: input.platform ?? resolved.platform,
            scope: input.scope ?? resolved.scope,
            repository: input.repository ?? resolved.repository,
        });
        const number = targetNumber(target);
        const kind = target.type === 'ticket' ? 'issue' : 'pull_request';
        // Every mode is allowed wherever the matching review is: the policy knows reviewers and triagers, not testers or investigators.
        const eligibilityRole: AgentRole = target.type === 'ticket' ? 'issue_triage' : 'code_reviewer';
        const { policy, result, target: code } = await this.policies.decide({ source: platform, scope }, { number, kind, ...(number <= 0 ? { labels: [] } : {}) }, 'manual', eligibilityRole);
        if (!result.ok || !code) throw new ForbiddenException(result.ok ? 'There is no code repository to work in' : result.reason);

        const role = this.roleFor(target, mode);
        const idempotencyKey = createHash('sha256').update(JSON.stringify([platform, scope, target, options, Math.floor(Date.now() / 60_000)])).digest('hex').slice(0, 48);
        return await this.jobs.createJob({
            repositoryFullName: code.repository,
            sourcePlugin: platform,
            sourceScope: scope,
            codePlugin: code.codePlugin,
            issueNumber: options.reportTo ?? number,
            issueTitle: jobTitle(mode, target, options.instruction),
            baseRef: checkoutRef(target) ?? code.baseBranch ?? null,
            triggerRequest: requestText(options.instruction, options.focus),
            ownerId: actor,
            agentProvider: policy.agentProvider,
            agentModel: policy.agentModel,
            timeoutSeconds: policy.jobTimeoutSeconds,
            policySnapshot: { ...policy },
            trigger: 'manual',
            triggerActor: actor,
            role,
            targetType: jobTargetType(target),
            target: jobTargetColumn(target, options),
            idempotencyKey,
        });
    }

    list(limit: number) {
        return this.jobsRepository.listReviews(limit);
    }
}
