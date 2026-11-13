import { BadRequestException, Controller, NotFoundException } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { routingContract } from '@agent-platform/api-contracts';
import { isPlatform, provides } from '@agent-platform/plugin-sdk';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { policyFromConfig } from '../policy/policy';
import { PolicyService } from '../policy/policy.service';
import { describeRule } from '../policy/routing';
import { AgentProviderRulesRepository, type AgentProviderRule, type AgentProviderRuleInput } from '../repositories/agent-provider-rules.repository';
import { BindingService } from '../services/binding.service';

import type { AgentRole } from '../utils/roles';

type RuleBody = {
    name: string;
    enabled: boolean;
    sourcePlugin: string | null;
    scopePattern: string | null;
    codePlugin: string | null;
    repositoryPattern: string | null;
    roles: AgentRole[];
    kinds: Array<'issue' | 'pull_request'>;
    labels: string[];
    agentProvider: string;
    agentModel: string | null;
};

const clean = (value: string | null) => (value && value.trim() ? value.trim() : null);

/** AI routing: which provider (and model) serves which work. Writes need an administrator. */
@Controller()
export class RoutingController {
    constructor(
        private readonly rules: AgentProviderRulesRepository,
        private readonly registry: PluginRegistry,
        private readonly policies: PolicyService,
        private readonly bindings: BindingService,
        private readonly events: PlatformEventsService,
    ) {}

    private view(row: AgentProviderRule) {
        return {
            id: row.id,
            position: row.position,
            name: row.name,
            enabled: row.enabled,
            sourcePlugin: row.sourcePlugin,
            scopePattern: row.scopePattern,
            codePlugin: row.codePlugin,
            repositoryPattern: row.repositoryPattern,
            roles: row.roles as RuleBody['roles'],
            kinds: row.kinds as RuleBody['kinds'],
            labels: row.labels,
            agentProvider: row.agentProvider,
            agentModel: row.agentModel,
            summary: describeRule(row),
        };
    }

    /** A rule may only name things that exist: an installed provider (and a model it offers), real platforms. */
    private async validated(body: RuleBody): Promise<AgentProviderRuleInput> {
        if (body.sourcePlugin) {
            const entry = this.registry.get(body.sourcePlugin);
            if (!entry || !isPlatform(entry.plugin) || !provides(entry.plugin, 'work-source')) throw new BadRequestException(`“${body.sourcePlugin}” is not a source of work`);
        }
        if (body.codePlugin) {
            const entry = this.registry.get(body.codePlugin);
            if (!entry || !isPlatform(entry.plugin) || !provides(entry.plugin, 'code-host')) throw new BadRequestException(`“${body.codePlugin}” is not a code platform`);
        }
        let provider;
        try {
            provider = await this.registry.agentProvider(body.agentProvider);
        } catch {
            throw new BadRequestException(`The AI provider “${body.agentProvider}” is not installed or is turned off`);
        }
        const model = clean(body.agentModel);
        if (model) {
            const models = await provider.plugin.models(provider.ctx).catch(() => []);
            if (models.length && !models.some((entry) => entry.id === model)) throw new BadRequestException(`The model “${model}” is not offered by ${provider.plugin.manifest.name}`);
        }
        return {
            name: body.name.trim(),
            enabled: body.enabled,
            sourcePlugin: clean(body.sourcePlugin),
            scopePattern: clean(body.scopePattern),
            codePlugin: clean(body.codePlugin),
            repositoryPattern: clean(body.repositoryPattern),
            roles: [...new Set(body.roles)],
            kinds: [...new Set(body.kinds)],
            labels: [...new Set(body.labels.map((label) => label.trim()).filter(Boolean))],
            agentProvider: body.agentProvider,
            agentModel: model,
            updatedBy: actorLabel(),
        };
    }

    @Implement(routingContract.list)
    list() {
        return implement(routingContract.list).handler(async () => ({ rules: (await this.rules.list()).map((rule) => this.view(rule)) }));
    }

    @RequireRole('admin')
    @Implement(routingContract.create)
    create() {
        return implement(routingContract.create).handler(async ({ input }) => {
            const row = await this.rules.create(await this.validated(input));
            this.events.emit('policies', 'routing');
            return { rule: this.view(row) };
        });
    }

    @RequireRole('admin')
    @Implement(routingContract.update)
    update() {
        return implement(routingContract.update).handler(async ({ input }) => {
            const { id, ...body } = input;
            const row = await this.rules.update(id, await this.validated(body));
            if (!row) throw new NotFoundException('Unknown rule');
            this.events.emit('policies', 'routing');
            return { rule: this.view(row) };
        });
    }

    @RequireRole('admin')
    @Implement(routingContract.remove)
    remove() {
        return implement(routingContract.remove).handler(async ({ input }) => {
            const removed = await this.rules.remove(input.id);
            if (removed) this.events.emit('policies', 'routing');
            return { removed };
        });
    }

    @RequireRole('admin')
    @Implement(routingContract.reorder)
    reorder() {
        return implement(routingContract.reorder).handler(async ({ input }) => {
            await this.rules.reorder(input.ids);
            this.events.emit('policies', 'routing');
            return { rules: (await this.rules.list()).map((rule) => this.view(rule)) };
        });
    }

    /** "Which provider would serve this work?" — the same code path a job takes, without creating one. */
    @Implement(routingContract.test)
    test() {
        return implement(routingContract.test).handler(async ({ input }) => {
            const where = { source: input.sourcePlugin, scope: input.scope };
            const base = await this.policies.repositoryPolicy(where).catch(() => policyFromConfig(null));
            const resolution = await this.bindings.resolve(where.source, where.scope);
            const target = resolution.ok ? resolution.target : null;
            const routed = await this.policies.routed(base, { ...where, target, role: input.role, kind: input.kind, labels: input.labels });
            const rule = routed.routedBy ? (await this.rules.list()).find((entry) => entry.id === routed.routedBy!.id) : undefined;
            return {
                codeTarget: target ? { plugin: target.codePlugin, repository: target.repository } : null,
                rule: rule ? { id: rule.id, name: rule.name, summary: describeRule(rule) } : null,
                provider: routed.agentProvider,
                model: routed.agentModel,
                problem: (await this.policies.providerVerdict(routed)) ?? (resolution.ok ? null : resolution.reason),
            };
        });
    }
}
