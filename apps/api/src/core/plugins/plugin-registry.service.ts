import { Injectable, Logger } from '@nestjs/common';
import {
    isAgentProvider,
    isHarness,
    isKnowledge,
    isExtension,
    isNotifier,
    isPlatform,
    parseManifest,
    provides,
    type AgentHarnessPlugin,
    type AgentProviderPlugin,
    type AnyPlugin,
    type CodeHostFacet,
    type NotifierPlugin,
    type PlatformCapability,
    type PlatformPlugin,
    type PluginContext,
    type PluginLogger,
    type WorkSourceFacet,
} from '@agent-platform/plugin-sdk';
import { EnvService } from '@/config/env/env.module';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PluginConfigService } from './plugin-config.service';

export type PluginSource = 'builtin' | 'external';

export interface RegisteredPlugin {
    plugin: AnyPlugin;
    source: PluginSource;
    /** Folder an external plugin was loaded from (so it can be uninstalled). */
    path?: string;
}

export class NoPlatformError extends Error {
    constructor(message = 'No platform plugin is enabled') {
        super(message);
        this.name = 'NoPlatformError';
    }
}

/**
 * The single place that knows which plugins exist. Core code asks for "the work source with this id", "the code
 * host with this id" or "the agent provider with this id" and never imports a concrete plugin. Work sources and
 * code hosts are separate capabilities of platform plugins, so a ticket on one platform can be solved in code on another.
 */
@Injectable()
export class PluginRegistry {
    private readonly plugins = new Map<string, RegisteredPlugin>();
    readonly loadErrors: Array<{ source: string; error: string }> = [];

    constructor(
        private readonly env: EnvService,
        private readonly configs: PluginConfigService,
        private readonly events: PlatformEventsService,
    ) {}

    register(plugin: AnyPlugin, source: PluginSource, path?: string): void {
        const manifest = parseManifest(plugin.manifest);
        if (!isPlatform(plugin) && !isAgentProvider(plugin) && !isNotifier(plugin) && !isHarness(plugin) && !isKnowledge(plugin) && !isExtension(plugin)) throw new Error(`Plugin "${manifest.id}" has an unknown kind`);
        if (this.plugins.has(manifest.id)) throw new Error(`A plugin with id "${manifest.id}" is already registered`);
        // Two providers claiming the same old name would make a stored policy resolve differently depending on load order.
        for (const alias of manifest.aliases ?? []) {
            const owner = this.pluginForAlias(alias);
            if (owner) throw new Error(`Plugin "${manifest.id}" claims the alias "${alias}", already used by "${owner}"`);
        }
        this.assertShape(plugin);
        this.plugins.set(manifest.id, { plugin, source, ...(path ? { path } : {}) });
    }

    /** The provider whose manifest declares `alias` (null when nobody does). */
    private pluginForAlias(alias: string): string | null {
        for (const { plugin } of this.list('agent-provider')) {
            if (plugin.manifest.aliases?.includes(alias)) return plugin.manifest.id;
        }
        return null;
    }

    /** Remove a plugin (uninstall). The caller decides whether that is allowed; built-ins are never removed. */
    unregister(id: string): RegisteredPlugin | undefined {
        const entry = this.plugins.get(id);
        if (!entry) return undefined;
        if (entry.source === 'builtin') throw new Error(`"${id}" is built in and cannot be removed`);
        this.plugins.delete(id);
        return entry;
    }

    private assertShape(plugin: AnyPlugin): void {
        const missing = (target: object, names: string[], label: string) => {
            for (const name of names) {
                if ((target as Record<string, unknown>)[name] === undefined) throw new Error(`Plugin "${plugin.manifest.id}" does not implement "${label}${name}"`);
            }
        };
        if (isPlatform(plugin)) {
            missing(plugin, ['getBot', 'status', 'sync', 'handleHttp'], '');
            if (provides(plugin, 'work-source')) {
                if (!plugin.workSource) throw new Error(`Plugin "${plugin.manifest.id}" provides work-source but has no "workSource" facet`);
                missing(plugin.workSource, ['gateway', 'handleWebhook', 'listScopes', 'listPeople', 'listWorkItems', 'listLabels'], 'workSource.');
            }
            if (provides(plugin, 'code-host')) {
                if (!plugin.codeHost) throw new Error(`Plugin "${plugin.manifest.id}" provides code-host but has no "codeHost" facet`);
                missing(plugin.codeHost, ['gateway', 'listRepositories', 'listBranches'], 'codeHost.');
            }
        } else if (isHarness(plugin)) {
            missing(plugin, ['systemPrompt'], '');
        } else {
            missing(plugin, isNotifier(plugin) ? ['check', 'notify'] : ['check', 'models', 'prepare'], '');
        }
    }

    list(kind?: AnyPlugin['manifest']['kind']): RegisteredPlugin[] {
        return [...this.plugins.values()].filter((entry) => !kind || entry.plugin.manifest.kind === kind);
    }

    get(id: string): RegisteredPlugin | undefined {
        return this.plugins.get(id);
    }

    private urls() {
        const api = (this.env.get('AUTH_BASE_URL') || `http://localhost:${this.env.get('API_PORT')}`).replace(/\/+$/, '');
        return {
            api,
            web: this.env.get('WEB_URL').replace(/\/+$/, ''),
            publicApi: (this.env.get('PUBLIC_API_URL') || api).replace(/\/+$/, ''),
        };
    }

    /** The address platforms (and browsers) use to reach this server from the internet. */
    get publicApiUrl(): string {
        return this.urls().publicApi;
    }

    async context(id: string): Promise<PluginContext> {
        const entry = this.plugins.get(id);
        if (!entry) throw new Error(`Unknown plugin "${id}"`);
        const manifest = entry.plugin.manifest;
        const resolved = await this.configs.resolve(manifest);
        const nest = new Logger(`plugin:${id}`);
        const logger: PluginLogger = {
            debug: (message) => nest.debug(message),
            info: (message) => nest.log(message),
            warn: (message) => nest.warn(message),
            error: (message) => nest.error(message),
        };
        return {
            pluginId: id,
            logger,
            config: resolved.values,
            secret: resolved.secret,
            store: this.configs.storeFor(id),
            urls: this.urls(),
            // A plugin call to a dead host must not hang a request forever: 30s unless the plugin passes its own signal.
            fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(30_000) }),
            notify: (topic) => this.events.emit(topic, id),
        };
    }

    async isEnabled(id: string): Promise<boolean> {
        const entry = this.plugins.get(id);
        return entry ? (await this.configs.resolve(entry.plugin.manifest)).enabled : false;
    }

    /**
     * The platform a call means when it names none (a picker's first choice): the only enabled one, or the first
     * enabled one with the capability. There is no "primary" platform: platforms are enabled when needed, and every
     * piece of work and code names its own.
     */
    async defaultPlatformId(capability?: PlatformCapability): Promise<string> {
        for (const { plugin } of this.platforms()) {
            if (capability && !provides(plugin, capability)) continue;
            if (await this.isEnabled(plugin.manifest.id)) return plugin.manifest.id;
        }
        throw new NoPlatformError('No platform is enabled yet: enable one on the Platforms page');
    }

    /**
     * Enabled platforms people can sign in to the dashboard with right now: they implement sign-in and it is set up
     * (a bot exists and the platform can build its sign-in page).
     */
    async signInOptions(redirectUri: string): Promise<Array<{ plugin: PlatformPlugin; ctx: PluginContext }>> {
        const out: Array<{ plugin: PlatformPlugin; ctx: PluginContext }> = [];
        for (const { plugin } of this.platforms()) {
            if (!plugin.signIn || !(await this.isEnabled(plugin.manifest.id))) continue;
            try {
                const ctx = await this.context(plugin.manifest.id);
                if (!(await plugin.getBot(ctx))) continue;
                if (await plugin.signIn.authorizeUrl(ctx, { state: 'probe', redirectUri })) out.push({ plugin, ctx });
            } catch {
                // A platform that is down cannot sign anyone in right now.
            }
        }
        return out;
    }

    /** Harnesses in registration order (built-ins first). Only enabled ones can shape a job. */
    harnesses(): AgentHarnessPlugin[] {
        return this.list('harness').map((entry) => entry.plugin as AgentHarnessPlugin);
    }

    /**
     * The harness a job runs under. A project can name one (`id`); otherwise the default is an enabled harness an
     * operator added (it must not lose silently to the built-in one), else the enabled built-in, else null (the worker
     * keeps its own prompt). A named harness that is missing or disabled falls back to the default.
     */
    async agentHarness(id?: string | null): Promise<{ plugin: AgentHarnessPlugin; ctx: PluginContext } | null> {
        const enabled: AgentHarnessPlugin[] = [];
        for (const plugin of this.harnesses()) if (await this.isEnabled(plugin.manifest.id)) enabled.push(plugin);
        const named = id ? enabled.find((plugin) => plugin.manifest.id === id) : undefined;
        const added = enabled.find((plugin) => this.get(plugin.manifest.id)?.source !== 'builtin');
        const chosen = named ?? added ?? enabled[0];
        return chosen ? { plugin: chosen, ctx: await this.context(chosen.manifest.id) } : null;
    }

    /** Installed platforms (any capability), enabled or not. */
    platforms(): Array<{ plugin: PlatformPlugin; source: PluginSource }> {
        return this.list('platform').map((entry) => ({ plugin: entry.plugin as PlatformPlugin, source: entry.source }));
    }

    /** One enabled platform by id. */
    async platform(id: string): Promise<{ plugin: PlatformPlugin; ctx: PluginContext }> {
        const entry = this.plugins.get(id);
        if (!entry || !isPlatform(entry.plugin)) throw new NoPlatformError(`The platform plugin "${id}" is not installed`);
        if (!(await this.isEnabled(id))) throw new NoPlatformError(`The platform plugin "${id}" is disabled`);
        return { plugin: entry.plugin, ctx: await this.context(id) };
    }

    /** An enabled platform used as a source of work. */
    async workSource(id: string): Promise<{ plugin: PlatformPlugin; facet: WorkSourceFacet; ctx: PluginContext }> {
        const { plugin, ctx } = await this.platform(id);
        if (!plugin.workSource || !provides(plugin, 'work-source')) throw new NoPlatformError(`"${plugin.manifest.name}" cannot be used as a source of work`);
        return { plugin, facet: plugin.workSource, ctx };
    }

    /** An enabled platform used as the place code lives. */
    async codeHost(id: string): Promise<{ plugin: PlatformPlugin; facet: CodeHostFacet; ctx: PluginContext }> {
        const { plugin, ctx } = await this.platform(id);
        if (!plugin.codeHost || !provides(plugin, 'code-host')) throw new NoPlatformError(`"${plugin.manifest.name}" does not host code`);
        return { plugin, facet: plugin.codeHost, ctx };
    }

    /** Enabled platforms with a capability, e.g. every place the bot can take work from. */
    async enabledWith(capability: PlatformCapability): Promise<Array<{ plugin: PlatformPlugin; ctx: PluginContext }>> {
        const out: Array<{ plugin: PlatformPlugin; ctx: PluginContext }> = [];
        for (const { plugin } of this.platforms()) {
            if (!provides(plugin, capability)) continue;
            if (await this.isEnabled(plugin.manifest.id)) out.push({ plugin, ctx: await this.context(plugin.manifest.id) });
        }
        return out;
    }

    async agentProvider(id: string): Promise<{ plugin: AgentProviderPlugin; ctx: PluginContext }> {
        const resolved = this.resolveProviderId(id);
        const entry = this.plugins.get(resolved);
        if (!entry || !isAgentProvider(entry.plugin)) throw new Error(`Unknown agent provider "${id}"`);
        if (!(await this.isEnabled(resolved))) throw new Error(`The agent provider "${id}" is disabled`);
        return { plugin: entry.plugin, ctx: await this.context(resolved) };
    }

    /**
     * The plugin id behind a stored provider name. Providers declare the ids they used to be stored under
     * (`aliases`), so old settings keep working without the core knowing any provider by name.
     */
    resolveProviderId(stored: string): string {
        const value = stored.trim();
        if (this.plugins.has(value)) return value;
        return this.pluginForAlias(value) ?? value;
    }

    /** Providers an operator may choose in a policy: installed and enabled. */
    async enabledProviders(): Promise<AgentProviderPlugin[]> {
        const out: AgentProviderPlugin[] = [];
        for (const entry of this.list('agent-provider')) {
            if (await this.isEnabled(entry.plugin.manifest.id)) out.push(entry.plugin as AgentProviderPlugin);
        }
        return out;
    }

    /** Notifiers that are installed and enabled: the platform tells each of them about notable events. */
    async enabledNotifiers(): Promise<Array<{ plugin: NotifierPlugin; ctx: PluginContext }>> {
        const out: Array<{ plugin: NotifierPlugin; ctx: PluginContext }> = [];
        for (const entry of this.list('notifier')) {
            const id = entry.plugin.manifest.id;
            if (await this.isEnabled(id)) out.push({ plugin: entry.plugin as NotifierPlugin, ctx: await this.context(id) });
        }
        return out;
    }
}
