import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { isPlatform, provides } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import type { AgentPlatformLinkRow } from '@/config/drizzle/schema';
import { AgentPlatformLinksRepository } from '../repositories/agent-platform-links.repository';
import { LINK_CAPABILITIES, linkAllows, linksFor, type LinkCapability, type LinkSubject, type PlatformLink } from '../utils/platform-links';
import { matchesPattern } from '../policy/paths';

export interface ReachableTarget {
    platform: string;
    platformName: string;
    /** A repository path or a project key. */
    scope: string;
    kind: 'repository' | 'project';
    capabilities: LinkCapability[];
    /** Names of the links that make it reachable. */
    via: string[];
}

export interface LinkInput {
    name?: string;
    enabled?: boolean;
    sourcePlugin?: string | null;
    sourcePattern?: string | null;
    targetPlugin: string;
    targetPattern?: string;
    capabilities: string[];
    roles?: string[];
    kinds?: string[];
    labels?: string[];
}

const asLink = (row: AgentPlatformLinkRow): PlatformLink => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    position: row.position,
    sourcePlugin: row.sourcePlugin,
    sourcePattern: row.sourcePattern,
    targetPlugin: row.targetPlugin,
    targetPattern: row.targetPattern || '*',
    capabilities: row.capabilities.filter((c): c is LinkCapability => (LINK_CAPABILITIES as readonly string[]).includes(c)),
    roles: row.roles,
    kinds: row.kinds,
    labels: row.labels,
});

/** Links between platforms: administration, and the questions the rest of the platform asks of them. */
@Injectable()
export class PlatformLinksService {
    constructor(
        private readonly repository: AgentPlatformLinksRepository,
        private readonly registry: PluginRegistry,
        private readonly events: PlatformEventsService,
    ) {}

    listRows(): Promise<AgentPlatformLinkRow[]> {
        return this.repository.list();
    }

    async list(): Promise<PlatformLink[]> {
        return (await this.listRows()).map(asLink);
    }

    /** The links that apply to this work. */
    async applicable(subject: LinkSubject): Promise<PlatformLink[]> {
        return linksFor(await this.list(), subject);
    }

    /** Whether a link lets this work use a target for a capability (the matching link, or null). */
    async allows(subject: LinkSubject, capability: LinkCapability, target: { platform: string; scope: string }): Promise<PlatformLink | null> {
        return linkAllows(await this.applicable(subject), capability, target);
    }

    private validate(input: LinkInput) {
        const capabilities = [...new Set(input.capabilities)].filter((c): c is LinkCapability => (LINK_CAPABILITIES as readonly string[]).includes(c));
        if (!capabilities.length) throw new BadRequestException('A link must allow at least one thing');
        const target = this.registry.get(input.targetPlugin);
        if (!target || !isPlatform(target.plugin)) throw new BadRequestException(`“${input.targetPlugin}” is not a platform`);
        if (capabilities.some((c) => c.startsWith('code-')) && !provides(target.plugin, 'code-host')) throw new BadRequestException(`${target.plugin.manifest.name} does not host code`);
        if (capabilities.some((c) => c === 'sub-issues' || c === 'notify') && !provides(target.plugin, 'work-source')) throw new BadRequestException(`${target.plugin.manifest.name} is not a source of work`);
        if (input.sourcePlugin) {
            const source = this.registry.get(input.sourcePlugin);
            if (!source || !isPlatform(source.plugin) || !provides(source.plugin, 'work-source')) throw new BadRequestException(`“${input.sourcePlugin}” is not a source of work`);
        }
        return capabilities;
    }

    async create(input: LinkInput, actor: string): Promise<AgentPlatformLinkRow> {
        const capabilities = this.validate(input);
        const existing = await this.repository.list();
        const row = await this.repository.create({
            name: (input.name ?? '').trim().slice(0, 120),
            enabled: input.enabled ?? true,
            position: existing.length ? Math.max(...existing.map((r) => r.position)) + 1 : 0,
            sourcePlugin: input.sourcePlugin || null,
            sourcePattern: input.sourcePattern?.trim() || null,
            targetPlugin: input.targetPlugin,
            targetPattern: input.targetPattern?.trim() || '*',
            capabilities,
            roles: input.roles ?? [],
            kinds: input.kinds ?? [],
            labels: input.labels ?? [],
            updatedBy: actor,
        });
        this.events.emit('policies', `link:${row.id}`);
        return row;
    }

    async update(id: string, input: LinkInput, actor: string): Promise<AgentPlatformLinkRow> {
        const capabilities = this.validate(input);
        const row = await this.repository.update(id, {
            name: (input.name ?? '').trim().slice(0, 120),
            enabled: input.enabled ?? true,
            sourcePlugin: input.sourcePlugin || null,
            sourcePattern: input.sourcePattern?.trim() || null,
            targetPlugin: input.targetPlugin,
            targetPattern: input.targetPattern?.trim() || '*',
            capabilities,
            roles: input.roles ?? [],
            kinds: input.kinds ?? [],
            labels: input.labels ?? [],
            updatedBy: actor,
        });
        if (!row) throw new NotFoundException('Link not found');
        this.events.emit('policies', `link:${id}`);
        return row;
    }

    async remove(id: string): Promise<boolean> {
        const removed = await this.repository.remove(id);
        if (removed) this.events.emit('policies', `link:${id}`);
        return removed;
    }

    /**
     * Everything this work may reach through links, for the dashboard's pickers: the target platforms' real
     * repositories and projects, filtered by each link's glob. A platform that is disabled or down is skipped.
     */
    async reachable(subject: LinkSubject, capability?: LinkCapability): Promise<ReachableTarget[]> {
        const applicable = (await this.applicable(subject)).filter((link) => !capability || link.capabilities.includes(capability) || (capability === 'code-read' && link.capabilities.includes('code-write')));
        const out = new Map<string, ReachableTarget>();
        const add = (link: PlatformLink, platform: string, platformName: string, scope: string, kind: ReachableTarget['kind']) => {
            if (!matchesPattern(scope, link.targetPattern)) return;
            // A project's own repository is not something it "reaches" through a link.
            if (platform === subject.sourcePlugin && scope === subject.scope && kind === 'repository') return;
            const key = `${platform}\u0000${scope}`;
            const entry = out.get(key) ?? { platform, platformName, scope, kind, capabilities: [], via: [] };
            for (const c of link.capabilities) if (!entry.capabilities.includes(c)) entry.capabilities.push(c);
            if (link.name && !entry.via.includes(link.name)) entry.via.push(link.name);
            out.set(key, entry);
        };
        for (const link of applicable) {
            try {
                const wantsCode = link.capabilities.some((c) => c.startsWith('code-'));
                const wantsWork = link.capabilities.some((c) => c !== 'code-read' && c !== 'code-write');
                if (wantsCode) {
                    const { plugin, facet, ctx } = await this.registry.codeHost(link.targetPlugin);
                    for (const repo of await facet.listRepositories(ctx)) add(link, link.targetPlugin, plugin.manifest.name, repo.fullName, 'repository');
                }
                if (wantsWork) {
                    const { plugin, facet, ctx } = await this.registry.workSource(link.targetPlugin);
                    for (const scope of await facet.listScopes(ctx)) add(link, link.targetPlugin, plugin.manifest.name, scope.id, scope.kind);
                }
            } catch {
                // A disabled or unreachable platform offers nothing for now; the others still do.
            }
        }
        return [...out.values()].sort((a, b) => a.platformName.localeCompare(b.platformName) || a.scope.localeCompare(b.scope));
    }
}
