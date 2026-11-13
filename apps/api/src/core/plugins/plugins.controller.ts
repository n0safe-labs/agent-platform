import { BadRequestException, Controller, NotFoundException } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { pluginsContract } from '@agent-platform/api-contracts';
import { isAgentProvider, isNotifier, isPlatform, type AnyPlugin, type ProviderCheck } from '@agent-platform/plugin-sdk';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { FieldOptionsCache, resolveFieldOptions } from './field-options';
import { PluginConfigService } from './plugin-config.service';
import { PluginInstallerService } from './plugin-installer.service';
import { PluginRegistry } from './plugin-registry.service';

const READINESS_TTL_MS = 30_000;
/** Above the slowest built-in provider check (8s) so a working but slow provider is never reported as "timed out". */
const CHECK_TIMEOUT_MS = 10_000;

/** Plugin management for the dashboard: manifests, masked settings, enable/disable, connection tests. */
@Controller()
export class PluginsController {
    private readonly readiness = new Map<string, { at: number; check: ProviderCheck }>();
    private readonly optionLists = new FieldOptionsCache();

    constructor(
        private readonly registry: PluginRegistry,
        private readonly configs: PluginConfigService,
        private readonly events: PlatformEventsService,
        private readonly installer: PluginInstallerService,
    ) {}

    /** Everyone signs in through some platform: refuse to switch off the last one that works while people could be locked out. */
    private async assertNotLastSignIn(id: string, verb: string): Promise<void> {
        const options = await this.registry.signInOptions('http://probe');
        if (options.some((option) => option.plugin.manifest.id === id) && options.length === 1) {
            throw new BadRequestException(`This is the only platform people sign in with: connect another one before ${verb} it`);
        }
    }

    private require(id: string): AnyPlugin {
        const entry = this.registry.get(id);
        if (!entry) throw new NotFoundException(`Unknown plugin "${id}"`);
        return entry.plugin;
    }

    private async describe(plugin: AnyPlugin) {
        const manifest = plugin.manifest;
        const view = await this.configs.view(manifest);
        return {
            id: manifest.id,
            kind: manifest.kind,
            name: manifest.name,
            description: manifest.description,
            version: manifest.version,
            homepage: manifest.homepage ?? null,
            source: this.registry.get(manifest.id)!.source,
            enabled: view.enabled,
            active: view.enabled,
            provides: manifest.provides ?? [],
            aliases: manifest.aliases ?? [],
            // How the platform groups work, so the dashboard shows what each integration really offers.
            dimensions: isPlatform(plugin) && plugin.workSource ? [...(plugin.workSource.dimensions ?? [{ id: 'project', label: 'Project', hint: 'The place the work comes from.', example: 'acme/portal', rank: 20 }])].sort((a, b) => a.rank - b.rank) : [],
            // `env` is a server-side detail (which variable backs a field): never sent to the browser.
            fields: manifest.config.map((field) => {
                const { env: _env, ...rest } = field as typeof field & { env?: string };
                return rest;
            }),
            values: view.values,
            secrets: view.secrets,
        };
    }

    /** What is remembered about a plugin (readiness, listed values) is stale once its settings change. */
    private forget(id: string): void {
        this.readiness.delete(id);
        this.optionLists.forget(id);
    }

    /** Provider readiness, cached briefly: a health check may call the network. */
    private async readinessOf(id: string): Promise<ProviderCheck> {
        const cached = this.readiness.get(id);
        if (cached && Date.now() - cached.at < READINESS_TTL_MS) return cached.check;
        let check: ProviderCheck;
        try {
            const { plugin, ctx } = await this.registry.agentProvider(id);
            check = await Promise.race([
                plugin.check(ctx),
                new Promise<ProviderCheck>((resolve) => setTimeout(() => resolve({ ready: false, detail: `The provider did not answer within ${CHECK_TIMEOUT_MS / 1000}s. It may be starting, busy, or unreachable.` }), CHECK_TIMEOUT_MS)),
            ]);
        } catch (error) {
            check = { ready: false, detail: error instanceof Error ? error.message : 'Check failed' };
        }
        this.readiness.set(id, { at: Date.now(), check });
        return check;
    }

    @RequireRole('admin')
    @Implement(pluginsContract.list)
    list() {
        return implement(pluginsContract.list).handler(async () => ({
            plugins: await Promise.all(this.registry.list().map((entry) => this.describe(entry.plugin))),
            loadErrors: this.registry.loadErrors,
            installEnabled: this.installer.enabled(),
        }));
    }

    @RequireRole('admin')
    @Implement(pluginsContract.configure)
    configure() {
        return implement(pluginsContract.configure).handler(async ({ input }) => {
            const plugin = this.require(input.pluginId);
            await this.configs.save(plugin.manifest, input.values, actorLabel());
            this.forget(plugin.manifest.id);
            this.events.emit('plugins', plugin.manifest.id);
            return { plugin: await this.describe(plugin) };
        });
    }

    @RequireRole('admin')
    @Implement(pluginsContract.validate)
    validate() {
        return implement(pluginsContract.validate).handler(async ({ input }) => {
            const plugin = this.require(input.pluginId);
            return { issues: await this.configs.check(plugin.manifest, input.values) };
        });
    }

    @RequireRole('admin')
    @Implement(pluginsContract.setEnabled)
    setEnabled() {
        return implement(pluginsContract.setEnabled).handler(async ({ input }) => {
            const plugin = this.require(input.pluginId);
            if (isPlatform(plugin) && !input.enabled) await this.assertNotLastSignIn(plugin.manifest.id, 'disabling');
            await this.configs.setEnabled(plugin.manifest, input.enabled, actorLabel());
            this.forget(plugin.manifest.id);
            this.events.emit('plugins', plugin.manifest.id);
            return { plugin: await this.describe(plugin) };
        });
    }

    @RequireRole('admin')
    @Implement(pluginsContract.clearSecret)
    clearSecret() {
        return implement(pluginsContract.clearSecret).handler(async ({ input }) => {
            const plugin = this.require(input.pluginId);
            await this.configs.clearSecret(plugin.manifest, input.key, actorLabel());
            this.forget(plugin.manifest.id);
            this.events.emit('plugins', plugin.manifest.id);
            return { plugin: await this.describe(plugin) };
        });
    }

    @RequireRole('admin')
    @Implement(pluginsContract.check)
    check() {
        return implement(pluginsContract.check).handler(async ({ input }) => {
            const plugin = this.require(input.pluginId);
            if (isNotifier(plugin)) {
                // An explicit test: the notifier may send a real test message.
                const result = await plugin.check(await this.registry.context(plugin.manifest.id));
                return { ready: result.ready, detail: result.detail, models: [] };
            }
            if (!isAgentProvider(plugin)) throw new BadRequestException('Only agent providers and notifiers can be tested here');
            this.forget(input.pluginId);
            const check = await this.readinessOf(input.pluginId);
            return { ready: check.ready, detail: check.detail, models: check.models ?? [] };
        });
    }

    @RequireRole('admin')
    @Implement(pluginsContract.install)
    install() {
        return implement(pluginsContract.install).handler(async ({ input }) => {
            const plugin = await this.installer.install(input, actorLabel());
            return { plugin: await this.describe(plugin) };
        });
    }

    @RequireRole('admin')
    @Implement(pluginsContract.uninstall)
    uninstall() {
        return implement(pluginsContract.uninstall).handler(async ({ input }) => {
            await this.installer.uninstall(input.pluginId, actorLabel());
            this.forget(input.pluginId);
            return { removed: true };
        });
    }

    @Implement(pluginsContract.models)
    models() {
        return implement(pluginsContract.models).handler(async ({ input }) => {
            const { plugin, ctx } = await this.registry.agentProvider(input.pluginId);
            try {
                return { models: await plugin.models(ctx), error: null };
            } catch (error) {
                // An empty list on its own looks like "no models": say what went wrong, so the policy form can too.
                return { models: [], error: error instanceof Error ? error.message : 'Could not list the models' };
            }
        });
    }

    @RequireRole('admin')
    @Implement(pluginsContract.fieldOptions)
    fieldOptions() {
        return implement(pluginsContract.fieldOptions).handler(async ({ input }) => {
            const plugin = this.require(input.pluginId);
            // A failure comes back as text, not as an HTTP error: the form shows it with a Retry and a way to type the value.
            return await this.optionLists.get(input.pluginId, input.key, input.query, async () => {
                try {
                    return await resolveFieldOptions(plugin, await this.registry.context(input.pluginId), input.key, input.query);
                } catch (error) {
                    return { options: [], error: error instanceof Error ? error.message : 'Could not list the values' };
                }
            });
        });
    }

    @Implement(pluginsContract.providers)
    providers() {
        return implement(pluginsContract.providers).handler(async () => {
            const enabled = await this.registry.enabledProviders();
            const providers = await Promise.all(
                enabled.map(async (plugin) => {
                    const check = await this.readinessOf(plugin.manifest.id);
                    return { id: plugin.manifest.id, name: plugin.manifest.name, ready: check.ready, detail: check.detail, aliases: plugin.manifest.aliases ?? [] };
                }),
            );
            return { providers };
        });
    }
}
