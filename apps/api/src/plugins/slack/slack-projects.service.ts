import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { isPlatform, provides } from '@agent-platform/plugin-sdk';
import { DatabaseService } from '@/core/database/database.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { agentBindings } from '@/config/drizzle/schema';

export interface SlackCodeTarget {
    codePlugin: string;
    repository: string;
    baseRef: string | null;
    via: 'binding' | 'same-platform' | 'fallback';
}

/**
 * Where a Slack command's project is solved. The binding is the same one the webhook pipeline uses ("Jira project PROJ
 * runs in acme/app"), read directly because the Slack app lives outside the jobs module's exported surface.
 */
@Injectable()
export class SlackProjectsService {
    constructor(
        private readonly database: DatabaseService,
        private readonly registry: PluginRegistry,
    ) {}

    async resolve(sourcePlugin: string, project: string, fallback: string | null): Promise<SlackCodeTarget | { error: string }> {
        const [binding] = await this.database.db
            .select()
            .from(agentBindings)
            .where(and(eq(agentBindings.sourcePlugin, sourcePlugin), eq(agentBindings.sourceScope, project)));
        if (binding) {
            if (!binding.enabled) return { error: `The code binding of ${project} is turned off` };
            return { codePlugin: binding.codePlugin, repository: binding.codeRepository, baseRef: binding.baseBranch, via: 'binding' };
        }
        const entry = this.registry.get(sourcePlugin);
        if (entry && isPlatform(entry.plugin) && provides(entry.plugin, 'code-host')) {
            return { codePlugin: sourcePlugin, repository: project, baseRef: null, via: 'same-platform' };
        }
        const parsed = /^([a-z0-9][a-z0-9-]{1,40}):(.+)$/.exec(fallback?.trim() ?? '');
        if (parsed) return { codePlugin: parsed[1], repository: parsed[2], baseRef: null, via: 'fallback' };
        return { error: `${project} has no code repository yet: add a binding, or set the fallback code target in the Slack app settings.` };
    }
}
