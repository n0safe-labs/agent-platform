import { BadRequestException, Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { codeHostContract } from '@agent-platform/api-contracts';
import type { PlatformCapability } from '@agent-platform/plugin-sdk';
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { PluginConfigService } from '@/core/plugins/plugin-config.service';
import { actorLabel } from '@/core/auth/principal';
import { RequireRole } from '@/core/auth/decorators';
import { AuthService } from '@/core/auth/auth.service';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { AgentWebhookDeliveriesRepository } from '../repositories/agent-webhook-deliveries.repository';

/**
 * Platforms (GitHub, Jira...) as the dashboard sees them. Every call names a platform plugin (`platform`), or means the
 * primary one; the answer comes from that plugin's own work-source or code-host facet.
 */
@Controller()
export class CodeHostController {
    constructor(
        private readonly registry: PluginRegistry,
        private readonly configs: PluginConfigService,
        private readonly events: PlatformEventsService,
        private readonly auth: AuthService,
        private readonly deliveries: AgentWebhookDeliveriesRepository,
    ) {}

    /** Where the platform must send its webhooks: null when GitHub/Jira could never reach this server. */
    private webhookUrlFor(platform: string): string | null {
        const publicApi = (this.registry.publicApiUrl ?? '').replace(/\/+$/, '');
        return publicApi && isPublicUrl(publicApi) ? `${publicApi}/webhooks/${platform}` : null;
    }

    private async platform(id?: string) {
        return await this.registry.platform(id ?? (await this.registry.defaultPlatformId()));
    }

    /**
     * Platforms are enabled when needed: starting to set one up (registering or connecting its bot) turns it on, since
     * its own redirects and webhooks only work while it is enabled.
     */
    private async platformToSetUp(id: string | undefined) {
        if (!id) throw new BadRequestException('Name the platform to set up');
        const entry = this.registry.get(id);
        if (entry && !(await this.registry.isEnabled(id))) {
            await this.configs.setEnabled(entry.plugin.manifest, true, actorLabel());
            this.events.emit('plugins', id);
        }
        return await this.registry.platform(id);
    }

    private async workSource(id?: string) {
        return await this.registry.workSource(id ?? (await this.registry.defaultPlatformId('work-source')));
    }

    private async codeHost(id?: string) {
        return await this.registry.codeHost(id ?? (await this.registry.defaultPlatformId('code-host')));
    }

    @Implement(codeHostContract.platforms)
    platforms() {
        return implement(codeHostContract.platforms).handler(async () => {
            const out = [];
            for (const { plugin } of this.registry.platforms()) {
                const id = plugin.manifest.id;
                const enabled = await this.registry.isEnabled(id);
                let bot = null;
                let configured = false;
                let warnings: string[] = [];
                if (enabled) {
                    try {
                        const ctx = await this.registry.context(id);
                        const status = await plugin.status(ctx);
                        configured = status.configured;
                        warnings = status.warnings ?? [];
                        bot = status.bot ? { name: status.bot.name, handle: status.bot.handle, avatarUrl: status.bot.avatarUrl } : null;
                    } catch {
                        // An unreachable platform is listed as not configured instead of breaking the whole page.
                    }
                }
                out.push({
                    id,
                    name: plugin.manifest.name,
                    provides: (plugin.manifest.provides ?? []) as PlatformCapability[],
                    enabled,
                    canSignIn: Boolean(plugin.signIn),
                    configured,
                    bot,
                    warnings,
                });
            }
            // Enabled platforms first, then by name.
            out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
            return { platforms: out };
        });
    }

    @Implement(codeHostContract.status)
    status() {
        return implement(codeHostContract.status).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            const status = await plugin.status(ctx);
            return {
                ...status,
                warnings: status.warnings ?? [],
                webhookHint: status.webhookHint ?? null,
                scopes: status.scopes ?? [],
                plugin: { id: plugin.manifest.id, name: plugin.manifest.name },
                provides: (plugin.manifest.provides ?? []) as PlatformCapability[],
                webhookUrl: this.webhookUrlFor(plugin.manifest.id),
                canConnectAccount: Boolean(plugin.speakingAccount),
                canCreateBot: Boolean(plugin.startRegistration),
                canLinkAssignee: Boolean(plugin.setAssignee),
                connect: plugin.connect
                    ? {
                          fields: plugin.connect.fields,
                          instructions: await plugin.connect.instructions(ctx),
                          canLookup: Boolean(plugin.connect.lookup),
                          groups: plugin.connect.groups ?? [],
                          links: plugin.connect.links?.(ctx) ?? [],
                      }
                    : null,
                rotate: plugin.rotate ? { fields: plugin.rotate.fields, instructions: await plugin.rotate.instructions(ctx), links: await plugin.rotate.links(ctx) } : null,
            };
        });
    }

    @Implement(codeHostContract.scopes)
    scopes() {
        return implement(codeHostContract.scopes).handler(async () => {
            const scopes = [];
            for (const { plugin, ctx } of await this.registry.enabledWith('work-source')) {
                try {
                    for (const scope of (await plugin.workSource!.listScopes(ctx))) {
                        scopes.push({ ...scope, platform: plugin.manifest.id, platformName: plugin.manifest.name });
                    }
                } catch {
                    // One platform being down must not hide the others.
                }
            }
            return { scopes };
        });
    }

    @Implement(codeHostContract.repositories)
    repositories() {
        return implement(codeHostContract.repositories).handler(async ({ input }) => {
            const { facet, ctx } = await this.codeHost(input.platform);
            return { repositories: await facet.listRepositories(ctx) };
        });
    }

    /** Works for the first-run setup session too: it may only set up platforms, and this is how one is turned on. */
    @RequireRole('admin')
    @Implement(codeHostContract.enable)
    enable() {
        return implement(codeHostContract.enable).handler(async ({ input }) => {
            await this.platformToSetUp(input.platform);
            return { enabled: true };
        });
    }

    @Implement(codeHostContract.botCheckName)
    botCheckName() {
        return implement(codeHostContract.botCheckName).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.checkBotName) return { ok: false, reason: `${plugin.manifest.name} does not create bots: connect an existing account instead` };
            return await plugin.checkBotName(ctx, input.name);
        });
    }

    @Implement(codeHostContract.startRegistration)
    startRegistration() {
        return implement(codeHostContract.startRegistration).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.startRegistration) throw new BadRequestException(`${plugin.manifest.name} does not create bots: connect an existing account instead`);
            return await plugin.startRegistration(ctx, input);
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.connectExisting)
    connectExisting() {
        return implement(codeHostContract.connectExisting).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.connect) throw new BadRequestException(`${plugin.manifest.name} cannot connect an existing bot`);
            const missing = plugin.connect.fields.find((field) => field.type !== 'toggle' && field.required && !input.values[field.key]?.trim());
            if (missing) throw new BadRequestException(`${missing.label} is required`);
            const result = await plugin.connect.submit(ctx, input.values);
            // Same as creating the bot through the platform's own flow: the first-run setup access ends and the bot's
            // owner becomes an administrator, so they can sign in right away. Only a platform people sign in with decides that.
            if (plugin.signIn) await this.auth.onAppConnected(plugin.manifest.id, result.bot.ownerLogin);
            this.events.emit('bot', plugin.manifest.id);
            return result;
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.lookupExisting)
    lookupExisting() {
        return implement(codeHostContract.lookupExisting).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platformToSetUp(input.platform);
            if (!plugin.connect?.lookup) throw new BadRequestException(`${plugin.manifest.name} cannot look accounts up`);
            return await plugin.connect.lookup(ctx, input.ref);
        });
    }

    @RequireRole('admin')
    @Implement(codeHostContract.rotateCredentials)
    rotateCredentials() {
        return implement(codeHostContract.rotateCredentials).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.rotate) throw new BadRequestException(`${plugin.manifest.name} credentials cannot be replaced from here`);
            const missing = plugin.rotate.fields.find((field) => field.type !== 'toggle' && field.required && !input.values[field.key]?.trim());
            if (missing) throw new BadRequestException(`${missing.label} is required`);
            const result = await plugin.rotate.submit(ctx, input.values);
            this.events.emit('bot', plugin.manifest.id);
            return result;
        });
    }

    @Implement(codeHostContract.setAssignee)
    setAssignee() {
        return implement(codeHostContract.setAssignee).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            if (!plugin.setAssignee) throw new BadRequestException(`${plugin.manifest.name} has no account to link`);
            return { bot: await plugin.setAssignee(ctx, input.personId) };
        });
    }

    @Implement(codeHostContract.disconnectSpeaker)
    disconnectSpeaker() {
        return implement(codeHostContract.disconnectSpeaker).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            await plugin.speakingAccount?.disconnect(ctx);
            return { disconnected: true };
        });
    }

    @Implement(codeHostContract.refresh)
    refresh() {
        return implement(codeHostContract.refresh).handler(async ({ input }) => {
            const { plugin, ctx } = await this.platform(input.platform);
            return await plugin.sync(ctx);
        });
    }

    @Implement(codeHostContract.people)
    people() {
        return implement(codeHostContract.people).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            return { people: await facet.listPeople(ctx) };
        });
    }

    @Implement(codeHostContract.workItems)
    workItems() {
        return implement(codeHostContract.workItems).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            const items = await facet.listWorkItems(ctx, input.repositoryFullName, input.kind);
            return { items: items.map(({ body: _body, ...item }) => item) };
        });
    }

    @Implement(codeHostContract.labels)
    labels() {
        return implement(codeHostContract.labels).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            return { labels: await facet.listLabels(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.branches)
    branches() {
        return implement(codeHostContract.branches).handler(async ({ input }) => {
            const { facet, ctx } = await this.codeHost(input.platform);
            return { branches: await facet.listBranches(ctx, input.repositoryFullName) };
        });
    }

    @Implement(codeHostContract.projects)
    projects() {
        return implement(codeHostContract.projects).handler(async ({ input }) => {
            const { facet, ctx } = await this.workSource(input.platform);
            return { projects: facet.listProjects ? await facet.listProjects(ctx) : [] };
        });
    }

    @Implement(codeHostContract.deliveries)
    deliveriesList() {
        return implement(codeHostContract.deliveries).handler(async ({ input }) => {
            const rows = await this.deliveries.recent({ sourcePlugin: input.platform, limit: input.limit });
            return {
                deliveries: rows.map((row) => ({
                    deliveryId: row.deliveryId,
                    sourcePlugin: row.sourcePlugin,
                    event: row.event,
                    action: row.action,
                    repositoryFullName: row.repositoryFullName,
                    outcome: (row.outcome ?? null) as 'created' | 'ignored' | 'rejected' | 'refreshed' | null,
                    reason: row.reason,
                    jobId: row.jobId,
                    receivedAt: row.receivedAt.toISOString(),
                })),
            };
        });
    }
}

