import { Controller, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { CAPABILITY_KINDS, policiesContract, policyConflicts } from '@agent-platform/api-contracts';
import { NATIVE_TOOLS } from '@agent-platform/plugin-sdk';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentProjectPoliciesRepository } from '../repositories/agent-project-policies.repository';
import { PolicyService } from '../policy/policy.service';

/** Policy overlays per project (board) of the code host. They can only narrow a repository policy (see policy.ts). */
@Controller()
export class PoliciesController {
    constructor(
        private readonly registry: PluginRegistry,
        private readonly projectPolicies: AgentProjectPoliciesRepository,
        private readonly events: PlatformEventsService,
        private readonly policies: PolicyService,
    ) {}

    private view(row: { projectId: string; enabled: boolean; overrides: Record<string, unknown>; updatedAt: Date }) {
        return { projectId: row.projectId, enabled: row.enabled, overrides: row.overrides, updatedAt: row.updatedAt.toISOString() };
    }

    @Implement(policiesContract.projects)
    projects() {
        return implement(policiesContract.projects).handler(async () => {
            const overlays = new Map((await this.projectPolicies.list()).map((row) => [row.projectId, row]));
            const hostProjects: Array<{ id: string; title: string; owner: string; url: string; platform: string; platformName: string }> = [];
            const problems: string[] = [];
            // Projects of every platform that has them (GitHub Projects today); one failing platform does not hide the others.
            for (const { plugin, ctx } of await this.registry.enabledWith('work-source')) {
                if (!plugin.workSource?.listProjects) continue;
                try {
                    for (const project of await plugin.workSource.listProjects(ctx)) {
                        hostProjects.push({ ...project, platform: plugin.manifest.id, platformName: plugin.manifest.name });
                    }
                } catch (error) {
                    problems.push(`${plugin.manifest.name}: ${sanitizeError(error)}`);
                }
            }
            let hint: string | null = null;
            if (problems.length) hint = `Could not list projects. ${problems.join('; ')}`;
            else if (!hostProjects.length) hint = 'No projects were found. If you use GitHub Projects, allow the bot to read them when you create it.';
            const known = new Set(hostProjects.map((project) => project.id));
            // An overlay whose project no platform lists any more is still shown: it keeps applying until someone removes it.
            const orphans = [...overlays.values()]
                .filter((row) => !known.has(row.projectId))
                .map((row) => ({ id: row.projectId, title: row.title, owner: row.owner, url: row.url, platform: '', platformName: '' }));
            return {
                supported: hostProjects.length > 0 || overlays.size > 0,
                hint,
                projects: [...hostProjects.map((project) => ({ ...project, url: project.url as string | null })), ...orphans].map((project) => ({
                    ...project,
                    policy: overlays.has(project.id) ? this.view(overlays.get(project.id)!) : null,
                })),
            };
        });
    }

    @RequireRole('admin')
    @Implement(policiesContract.saveProject)
    saveProject() {
        return implement(policiesContract.saveProject).handler(async ({ input }) => {
            // An overlay that contradicts itself or names things this platform does not have is refused before it is stored.
            const conflicts = policyConflicts(input.overrides, { tools: NATIVE_TOOLS, capabilities: CAPABILITY_KINDS });
            if (conflicts.length) throw new UnprocessableEntityException(conflicts.map((conflict) => conflict.message).join('; '));
            // Titles come from the host, never from the browser.
            let project: { id: string; title: string; owner: string; url: string } | undefined;
            for (const { plugin, ctx } of await this.registry.enabledWith('work-source')) {
                if (!plugin.workSource?.listProjects) continue;
                project = (await plugin.workSource.listProjects(ctx).catch(() => [])).find((entry) => entry.id === input.projectId);
                if (project) break;
            }
            const existing = await this.projectPolicies.get(input.projectId);
            if (!project && !existing) throw new NotFoundException('Unknown project');
            const row = await this.projectPolicies.upsert({
                projectId: input.projectId,
                title: project?.title ?? existing!.title,
                owner: project?.owner ?? existing!.owner,
                url: project?.url ?? existing?.url ?? null,
                enabled: input.enabled,
                overrides: input.overrides as Record<string, unknown>,
                updatedBy: actorLabel(),
            });
            this.events.emit('policies', input.projectId);
            return { policy: this.view(row) };
        });
    }

    @RequireRole('admin')
    @Implement(policiesContract.removeProject)
    removeProject() {
        return implement(policiesContract.removeProject).handler(async ({ input }) => {
            const removed = await this.projectPolicies.remove(input.projectId);
            if (removed) this.events.emit('policies', input.projectId);
            return { removed };
        });
    }

    @Implement(policiesContract.simulate)
    simulate() {
        return implement(policiesContract.simulate).handler(async ({ input }) =>
            this.policies.simulate({ source: input.source ?? '', scope: input.scope ?? '' }, input.job, input.projectIds),
        );
    }
}
