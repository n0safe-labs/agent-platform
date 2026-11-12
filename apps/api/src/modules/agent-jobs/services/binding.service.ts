import { BadRequestException, Injectable } from '@nestjs/common';
import { isPlatform, provides } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { AgentBindingsRepository, type AgentBinding } from '../repositories/agent-bindings.repository';

/** Where the code for a piece of work lives. */
export interface CodeTarget {
    codePlugin: string;
    repository: string;
    /** Branch pull requests are based on; null = the repository's default branch. */
    baseBranch: string | null;
    /** `binding`: an operator chained the scope to this repository. `same-platform`: the platform hosts its own code. */
    via: 'binding' | 'same-platform';
}

export type TargetResolution = { ok: true; target: CodeTarget } | { ok: false; reason: string };

/**
 * Chains a source of work to the code it is applied against. "Jira project PROJ is solved in acme/app on GitHub" is a
 * binding; a GitHub repository needs none, because GitHub is a code host too and the scope is its own repository.
 */
@Injectable()
export class BindingService {
    constructor(
        private readonly bindings: AgentBindingsRepository,
        private readonly registry: PluginRegistry,
    ) {}

    /** The code target of a work scope, or why there is none. Never throws for "not configured". */
    async resolve(sourcePlugin: string, scope: string): Promise<TargetResolution> {
        const row = await this.bindings.find(sourcePlugin, scope);
        if (row) {
            if (!row.enabled) return { ok: false, reason: `The code binding of ${scope} is turned off` };
            try {
                await this.registry.codeHost(row.codePlugin);
            } catch {
                return { ok: false, reason: `The code platform “${row.codePlugin}” bound to ${scope} is not installed or is turned off` };
            }
            return { ok: true, target: { codePlugin: row.codePlugin, repository: row.codeRepository, baseBranch: row.baseBranch, via: 'binding' } };
        }
        const entry = this.registry.get(sourcePlugin);
        if (entry && isPlatform(entry.plugin) && provides(entry.plugin, 'code-host')) {
            return { ok: true, target: { codePlugin: sourcePlugin, repository: scope, baseBranch: null, via: 'same-platform' } };
        }
        return { ok: false, reason: `${scope} has no code repository to work in: bind it to one first` };
    }

    list(): Promise<AgentBinding[]> {
        return this.bindings.list();
    }

    async save(
        input: { sourcePlugin: string; sourceScope: string; codePlugin: string; codeRepository: string; baseBranch?: string | null; enabled: boolean },
        actor: string,
    ): Promise<AgentBinding> {
        const source = this.registry.get(input.sourcePlugin);
        if (!source || !isPlatform(source.plugin) || !provides(source.plugin, 'work-source')) {
            throw new BadRequestException(`“${input.sourcePlugin}” is not a source of work`);
        }
        let code;
        try {
            code = await this.registry.codeHost(input.codePlugin);
        } catch (error) {
            throw new BadRequestException(error instanceof Error ? error.message : `“${input.codePlugin}” cannot host code`);
        }
        // The repository must be one the bot can actually reach (no typos, no strangers). A platform that cannot list
        // its repositories is trusted; the first job would fail with a precise reason instead.
        const repositories = await code.facet.listRepositories(code.ctx).catch(() => []);
        if (repositories.length && !repositories.some((repo) => repo.fullName.toLowerCase() === input.codeRepository.toLowerCase())) {
            throw new BadRequestException(`${input.codeRepository} is not accessible to the bot on ${code.plugin.manifest.name}`);
        }
        return await this.bindings.upsert({
            sourcePlugin: input.sourcePlugin,
            sourceScope: input.sourceScope,
            codePlugin: input.codePlugin,
            codeRepository: input.codeRepository,
            baseBranch: input.baseBranch?.trim() || null,
            enabled: input.enabled,
            updatedBy: actor,
        });
    }

    remove(id: string): Promise<boolean> {
        return this.bindings.remove(id);
    }
}
