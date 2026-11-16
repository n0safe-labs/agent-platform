import { Injectable, Logger, Optional } from '@nestjs/common';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentProjectPoliciesRepository } from '../repositories/agent-project-policies.repository';
import { AgentProviderRulesRepository } from '../repositories/agent-provider-rules.repository';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { BindingService, type CodeTarget } from '../services/binding.service';
import {
    checkEligibility,
    policyFromConfig,
    providerAllowed,
    resolvePolicy,
    type Eligibility,
    type EffectivePolicy,
    type ProjectOverlay,
    type ProjectOverrides,
    type Subject,
    type TargetKind,
} from './policy';
import { CostsService } from '@/modules/costs/costs.service';
import { routeProvider, type RoutingRule } from './routing';
import { simulatePolicy, type PolicySimulation, type SimulationJob } from './simulate';
import type { AgentRole } from '../utils/roles';

/** A place work comes from: a repository or a project on one platform. */
export interface WorkScope {
    /** Platform plugin id. */
    source: string;
    /** `owner/name` on GitHub, the project key on Jira. */
    scope: string;
}

export interface ItemPolicy {
    policy: EffectivePolicy;
    /** Set when project membership could not be read while overlays exist: callers must refuse (fail closed). */
    unavailable?: string;
}

const DAY_MS = 24 * 3600 * 1000;

/** Loads policies and applies the pure engine. The single place that knows where policy data lives. */
@Injectable()
export class PolicyService {
    private readonly logger = new Logger(PolicyService.name);

    constructor(
        private readonly configs: AgentRepositoryConfigsRepository,
        private readonly projectPolicies: AgentProjectPoliciesRepository,
        private readonly jobs: AgentJobsRepository,
        private readonly registry: PluginRegistry,
        private readonly bindings: BindingService,
        private readonly rules: AgentProviderRulesRepository,
        @Optional() private readonly costs?: CostsService,
    ) {}

    async repositoryPolicy(where: WorkScope): Promise<EffectivePolicy> {
        return policyFromConfig(await this.configs.findByScope(where.source, where.scope));
    }

    private overlayOf(row: { projectId: string; title: string; enabled: boolean; overrides: Record<string, unknown> }): ProjectOverlay {
        return { projectId: row.projectId, title: row.title, enabled: row.enabled, overrides: row.overrides as ProjectOverrides };
    }

    /** The policy for one work item: the scope's policy narrowed by the overlays of the projects it belongs to. */
    async forItem(where: WorkScope, number: number, kind: TargetKind): Promise<ItemPolicy> {
        const base = await this.repositoryPolicy(where);
        const overlays = await this.projectPolicies.list();
        // A release or a list of commits is not an item: no project membership to read, the repository's own policy applies.
        if (!overlays.length || !base.enabled || number <= 0) return { policy: base };
        try {
            const { facet, ctx } = await this.registry.workSource(where.source);
            // A platform without projects has no membership: overlays (made on another platform) simply do not apply.
            const member = new Set((facet.projectsOfItem ? await facet.projectsOfItem(ctx, where.scope, number, kind) : []).map((project) => project.id));
            return { policy: resolvePolicy(base, overlays.filter((row) => member.has(row.projectId)).map((row) => this.overlayOf(row))) };
        } catch (error) {
            this.logger.warn(`Could not read project membership of ${where.source}:${where.scope}#${number}: ${sanitizeError(error)}`);
            return { policy: base, unavailable: 'Could not read which projects this item belongs to' };
        }
    }

    /** Same, for many items at once (the assign picker), reading project membership with limited concurrency. */
    async forItems(where: WorkScope, items: Array<{ number: number; kind: TargetKind }>): Promise<ItemPolicy[]> {
        const base = await this.repositoryPolicy(where);
        const overlays = await this.projectPolicies.list();
        if (!overlays.length || !base.enabled) return items.map(() => ({ policy: base }));
        const out: ItemPolicy[] = new Array(items.length);
        let next = 0;
        const worker = async () => {
            while (next < items.length) {
                const index = next++;
                out[index] = await this.forItem(where, items[index].number, items[index].kind);
            }
        };
        await Promise.all(Array.from({ length: Math.min(5, items.length) }, worker));
        return out;
    }

    /** Dry-run a hypothetical job without writing anything. Omitted project ids mean every overlay (the strictest case). */
    async simulate(where: WorkScope, job: SimulationJob, projectIds?: readonly string[]): Promise<PolicySimulation> {
        const base = await this.repositoryPolicy(where);
        const overlays = await this.projectPolicies.list();
        const chosen = projectIds === undefined ? overlays : overlays.filter((row) => projectIds.includes(row.projectId));
        return simulatePolicy(resolvePolicy(base, chosen.map((row) => this.overlayOf(row))), job);
    }

    /** Labels of an item, read from its platform. An unreadable item has none (a label requirement then refuses it). */
    private async labelsOf(where: WorkScope, number: number): Promise<string[]> {
        try {
            const { facet } = await this.registry.workSource(where.source);
            return (await facet.gateway.getIssue(where.scope, number))?.labels ?? [];
        } catch {
            return [];
        }
    }

    /**
     * Why a policy's provider/model cannot be used (not allowed by its lists, not installed, turned off), or null.
     * Applies to the provider AFTER routing, because that is the one a job would really use.
     */
    async providerVerdict(policy: EffectivePolicy): Promise<string | null> {
        const notAllowed = providerAllowed(policy, (id) => this.registry.resolveProviderId(id));
        if (notAllowed) return notAllowed;
        const id = this.registry.resolveProviderId(policy.agentProvider);
        if (!this.registry.get(id)) return `The agent provider “${policy.agentProvider}” is not installed`;
        if (!(await this.registry.isEnabled(id))) return `The agent provider “${policy.agentProvider}” is turned off`;
        return null;
    }

    /**
     * Applies the AI routing rules on top of a policy: the first matching rule picks the provider (and model); with no
     * match the policy's own choice stands. Returns a new policy; the input is not changed.
     */
    async routed(
        policy: EffectivePolicy,
        subject: { source: string; scope: string; target: CodeTarget | null; role?: string; kind: TargetKind; labels: string[] },
        rules?: RoutingRule[],
    ): Promise<EffectivePolicy> {
        const list = rules ?? (await this.rules.list());
        const rule = routeProvider(list, {
            sourcePlugin: subject.source,
            scope: subject.scope,
            codePlugin: subject.target?.codePlugin ?? subject.source,
            repository: subject.target?.repository ?? subject.scope,
            role: subject.role,
            kind: subject.kind,
            labels: subject.labels,
        });
        if (!rule) return policy;
        return { ...policy, agentProvider: rule.agentProvider, agentModel: rule.agentModel, routedBy: { id: rule.id, name: rule.name } };
    }

    /** The rules, loaded once (a picker routes many items). */
    loadRules(): Promise<RoutingRule[]> {
        return this.rules.list();
    }

    /**
     * Eligibility including the fail-closed rule, the code target, AI routing, the provider allow-list and the rolling
     * limits. `target` is where the work will be applied (null only when refused for lack of one).
     */
    async decide(
        where: WorkScope,
        item: { number: number; kind: TargetKind; labels?: string[] },
        trigger: Subject['trigger'],
        role?: AgentRole,
    ): Promise<{ policy: EffectivePolicy; result: Eligibility; target: CodeTarget | null }> {
        const resolved = await this.forItem(where, item.number, item.kind);
        const refuse = (policy: EffectivePolicy, code: 'disabled' | 'target' | 'provider', reason: string, target: CodeTarget | null = null) => ({
            policy,
            result: { ok: false, code, reason } as const,
            target,
        });
        if (resolved.unavailable) return refuse(resolved.policy, 'disabled', resolved.unavailable);
        // The caller may already know the labels (a webhook carries them); otherwise ask the platform.
        const labels = item.labels ?? (await this.labelsOf(where, item.number));
        const eligibility = checkEligibility(resolved.policy, { kind: item.kind, labels, trigger }, role);
        if (!eligibility.ok) return { policy: resolved.policy, result: eligibility, target: null };

        const resolution = await this.bindings.resolve(where.source, where.scope);
        if (!resolution.ok) return refuse(resolved.policy, 'target', resolution.reason);
        const target = resolution.target;

        const policy = await this.routed(resolved.policy, { ...where, target, role, kind: item.kind, labels });
        // A policy that names a provider which is missing or switched off can never run: say so now, not after queueing.
        const provider = await this.providerVerdict(policy);
        if (provider) return refuse(policy, 'provider', provider, target);

        if (policy.dailyJobLimit > 0) {
            const used = await this.jobs.countCreatedSince(where.source, where.scope, new Date(Date.now() - DAY_MS));
            if (used >= policy.dailyJobLimit) return refuse(policy, 'disabled', `The daily limit of ${policy.dailyJobLimit} jobs for ${where.scope} is reached`, target);
        }
        if (policy.monthlyJobLimit > 0) {
            const used = await this.jobs.countCreatedSince(where.source, where.scope, new Date(Date.now() - 30 * DAY_MS));
            if (used >= policy.monthlyJobLimit) return refuse(policy, 'disabled', `The monthly limit of ${policy.monthlyJobLimit} jobs for ${where.scope} is reached`, target);
        }
        // A reached monthly budget set to "block" refuses new work; a costs error never blocks a job.
        const budgetReason = await this.costs?.blockReason(`${where.source}:${where.scope}`).catch(() => null);
        if (budgetReason) return refuse(policy, 'disabled', budgetReason, target);
        return { policy, result: eligibility, target };
    }
}
