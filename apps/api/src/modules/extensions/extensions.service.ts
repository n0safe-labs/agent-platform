import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EXTENSION_PERMISSIONS, isExtension, type ExtensionJobInfo, type ExtensionPanelRequest, type ExtensionPermission, type ExtensionPlugin, type ExtensionTool, type PluginContext } from '@agent-platform/plugin-sdk';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { effectivePermissions, mayServeJob, mayUseTool, NO_ACCESS, projectOf, type ExtensionAccess, type JobLike } from './access';
import { ExtensionsRepository } from './extensions.repository';
import { confinedFetch } from './network';
import { cap, withTimeout } from './util';

export const TOOLS_TIMEOUT_MS = 3_000;
export const TOOL_CALL_TIMEOUT_MS = 15_000;
export const TOOL_RESULT_MAX_CHARS = 12_000;
export const PANEL_TIMEOUT_MS = 10_000;
export const PANEL_MAX_HTML_BYTES = 1024 * 1024;
const CHECK_TIMEOUT_MS = 3_000;
const TOOLS_CACHE_MS = 30_000;
const MAX_TOOLS = 40;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export interface ExtensionView {
    id: string;
    name: string;
    description: string;
    version: string;
    enabled: boolean;
    ready: boolean;
    detail: string | null;
    requested: ExtensionPermission[];
    granted: ExtensionPermission[];
    network: string[];
    tools: Array<{ name: string; description: string; readOnly: boolean }>;
    panels: Array<{ id: string; title: string; icon: string | null; placement: 'nav' | 'job' }>;
    access: { roles: string[]; projects: string[]; allProjects: boolean; disabledTools: string[] };
    calls7d: number;
    errors7d: number;
    lastCallAt: string | null;
}

export interface ToolCallResult {
    content: string;
    isError: boolean;
}

/** Everything about extension plugins except the background parts (events, prompt text) and the ledger. */
@Injectable()
export class ExtensionsService {
    private readonly logger = new Logger(ExtensionsService.name);
    private readonly toolCache = new Map<string, { at: number; tools: ExtensionTool[] }>();

    constructor(
        private readonly registry: PluginRegistry,
        private readonly repo: ExtensionsRepository,
    ) {}

    /** Installed extension plugins (enabled or not). */
    extensions(): ExtensionPlugin[] {
        return this.registry
            .list('extension')
            .map((entry) => entry.plugin)
            .filter(isExtension);
    }

    get(id: string): ExtensionPlugin | undefined {
        const entry = this.registry.get(id);
        return entry && isExtension(entry.plugin) ? entry.plugin : undefined;
    }

    require(id: string): ExtensionPlugin {
        const plugin = this.get(id);
        if (!plugin) throw new NotFoundException(`Unknown extension "${id}"`);
        return plugin;
    }

    async access(id: string): Promise<ExtensionAccess> {
        const row = await this.repo.findSettings(id);
        return row ? { granted: row.granted, roles: row.roles, projects: row.projects, allProjects: row.allProjects, disabledTools: row.disabledTools } : { ...NO_ACCESS };
    }

    async effective(plugin: ExtensionPlugin, access?: ExtensionAccess): Promise<ExtensionPermission[]> {
        const rules = access ?? (await this.access(plugin.manifest.id));
        return effectivePermissions(plugin.manifest.permissions, rules.granted);
    }

    /** The plugin's context with `fetch` confined to the manifest's hosts (and only when `network` is granted). */
    async context(plugin: ExtensionPlugin, access?: ExtensionAccess): Promise<PluginContext> {
        const id = plugin.manifest.id;
        const [ctx, effective] = await Promise.all([this.registry.context(id), this.effective(plugin, access)]);
        return { ...ctx, fetch: confinedFetch({ pluginId: id, allowedHosts: plugin.manifest.network ?? [], networkGranted: effective.includes('network'), base: ctx.fetch }) };
    }

    /** The extension's tools (cached briefly; a slow or failing extension yields none). Not filtered by permissions. */
    async tools(plugin: ExtensionPlugin, access?: ExtensionAccess): Promise<ExtensionTool[]> {
        const id = plugin.manifest.id;
        const cached = this.toolCache.get(id);
        if (cached && Date.now() - cached.at < TOOLS_CACHE_MS) return cached.tools;
        let tools: ExtensionTool[] = [];
        if (plugin.tools) {
            try {
                const ctx = await this.context(plugin, access);
                const listed = await withTimeout(() => plugin.tools!(ctx), TOOLS_TIMEOUT_MS, 'tools()');
                tools = (Array.isArray(listed) ? listed : []).filter((tool) => tool && TOOL_NAME.test(tool.name) && typeof tool.description === 'string').slice(0, MAX_TOOLS);
            } catch (error) {
                this.logger.warn(`Extension "${id}" could not list its tools: ${sanitizeError(error)}`);
            }
        }
        this.toolCache.set(id, { at: Date.now(), tools });
        return tools;
    }

    /** Tools of enabled extensions this job may use (all access rules applied). */
    async toolsForJob(job: JobLike & { role: string }): Promise<Array<{ pluginId: string; tool: ExtensionTool }>> {
        const out: Array<{ pluginId: string; tool: ExtensionTool }> = [];
        const project = projectOf(job);
        for (const plugin of this.extensions()) {
            const id = plugin.manifest.id;
            try {
                const [enabled, access] = await Promise.all([this.registry.isEnabled(id), this.access(id)]);
                const effective = effectivePermissions(plugin.manifest.permissions, access.granted);
                if (!effective.includes('tools') || !mayServeJob({ effective, enabled, access, job: { role: job.role, project } })) continue;
                for (const tool of await this.tools(plugin, access)) {
                    if (mayUseTool({ effective, enabled, access, job: { role: job.role, project }, tool })) out.push({ pluginId: id, tool });
                }
            } catch (error) {
                this.logger.warn(`Could not offer the tools of "${id}": ${sanitizeError(error)}`);
            }
        }
        return out;
    }

    /** Call a tool for a job. Never throws: problems come back as `isError`. Every call is recorded and counted. */
    async callTool(pluginId: string, toolName: string, args: Record<string, unknown>, job: JobLike & { id: string; role: string }): Promise<ToolCallResult> {
        const started = Date.now();
        let result: ToolCallResult;
        try {
            result = await this.run(pluginId, toolName, args, job);
        } catch (error) {
            result = { content: `The tool failed: ${sanitizeError(error)}`, isError: true };
        }
        const ms = Date.now() - started;
        try {
            await this.repo.recordCall({ pluginId, tool: toolName, jobId: job.id, ok: !result.isError, ms, error: result.isError ? result.content.slice(0, 500) : null });
            await this.repo.bumpUsage({ feature: `ext:${pluginId}:${toolName}`, project: projectOf(job), jobId: job.id });
        } catch (error) {
            this.logger.warn(`Could not record a call to "${pluginId}__${toolName}": ${sanitizeError(error)}`);
        }
        return result;
    }

    private async run(pluginId: string, toolName: string, args: Record<string, unknown>, job: JobLike & { id: string; role: string }): Promise<ToolCallResult> {
        const plugin = this.get(pluginId);
        if (!plugin?.callTool) return { content: `Unknown extension tool "${pluginId}__${toolName}"`, isError: true };
        const [enabled, access] = await Promise.all([this.registry.isEnabled(pluginId), this.access(pluginId)]);
        const effective = effectivePermissions(plugin.manifest.permissions, access.granted);
        const project = projectOf(job);
        const tool = (await this.tools(plugin, access)).find((candidate) => candidate.name === toolName);
        if (!tool || !mayUseTool({ effective, enabled, access, job: { role: job.role, project }, tool })) {
            return { content: `The tool "${pluginId}__${toolName}" is not available to this job`, isError: true };
        }
        const ctx = await this.context(plugin, access);
        const info: ExtensionJobInfo = { jobId: job.id, role: job.role, project, repository: job.repositoryFullName };
        const response = await withTimeout(() => plugin.callTool!(ctx, { tool: toolName, args, job: info }), TOOL_CALL_TIMEOUT_MS, `${pluginId}__${toolName}`);
        const content = typeof response?.content === 'string' ? response.content : '';
        return { content: cap(content, TOOL_RESULT_MAX_CHARS), isError: response?.isError === true };
    }

    /** Health of the extension itself (bounded). */
    async health(plugin: ExtensionPlugin, access?: ExtensionAccess): Promise<{ ready: boolean; detail: string | null }> {
        try {
            const ctx = await this.context(plugin, access);
            const result = await withTimeout(() => plugin.check(ctx), CHECK_TIMEOUT_MS, 'check()');
            return { ready: result.ready === true, detail: result.detail ? cap(String(result.detail), 300) : null };
        } catch (error) {
            return { ready: false, detail: sanitizeError(error).slice(0, 300) };
        }
    }

    async view(plugin: ExtensionPlugin, stats?: Map<string, { calls: number; errors: number; lastCallAt: Date | null }>): Promise<ExtensionView> {
        const id = plugin.manifest.id;
        const access = await this.access(id);
        const [enabled, health, tools, callStats] = await Promise.all([
            this.registry.isEnabled(id),
            this.health(plugin, access),
            this.tools(plugin, access),
            stats ? Promise.resolve(stats) : this.statsByPlugin(),
        ]);
        const stat = callStats.get(id);
        return {
            id,
            name: plugin.manifest.name,
            description: plugin.manifest.description ?? '',
            version: plugin.manifest.version,
            enabled,
            ready: health.ready,
            detail: health.detail,
            requested: EXTENSION_PERMISSIONS.filter((permission) => (plugin.manifest.permissions ?? []).includes(permission)),
            granted: effectivePermissions(plugin.manifest.permissions, access.granted),
            network: [...(plugin.manifest.network ?? [])],
            tools: tools.map((tool) => ({ name: tool.name, description: tool.description, readOnly: tool.readOnly === true })),
            panels: (plugin.panels ?? []).map((panel) => ({ id: panel.id, title: panel.title, icon: panel.icon ?? null, placement: panel.placement })),
            access: { roles: access.roles, projects: access.projects, allProjects: access.allProjects, disabledTools: access.disabledTools },
            calls7d: stat?.calls ?? 0,
            errors7d: stat?.errors ?? 0,
            lastCallAt: stat?.lastCallAt ? stat.lastCallAt.toISOString() : null,
        };
    }

    private async statsByPlugin() {
        return new Map((await this.repo.callStats(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000))).map((row) => [row.pluginId, row] as const));
    }

    async overview(): Promise<ExtensionView[]> {
        const stats = await this.statsByPlugin();
        return await Promise.all(this.extensions().map((plugin) => this.view(plugin, stats)));
    }

    async grant(id: string, permissions: readonly ExtensionPermission[], by: string): Promise<ExtensionView> {
        const plugin = this.require(id);
        const requested = plugin.manifest.permissions ?? [];
        const unknown = permissions.filter((permission) => !requested.includes(permission));
        if (unknown.length) throw new BadRequestException(`"${id}" did not ask for: ${unknown.join(', ')}`);
        await this.repo.upsertSettings(id, { granted: [...new Set(permissions)] }, by);
        this.toolCache.delete(id);
        return await this.view(plugin);
    }

    async setAccess(id: string, input: { roles: string[]; projects: string[]; allProjects: boolean; disabledTools: string[] }, by: string): Promise<ExtensionView> {
        const plugin = this.require(id);
        await this.repo.upsertSettings(id, { roles: [...new Set(input.roles)], projects: [...new Set(input.projects)], allProjects: input.allProjects, disabledTools: [...new Set(input.disabledTools)] }, by);
        return await this.view(plugin);
    }

    /** Panels of enabled extensions with `ui` granted. */
    async panels(): Promise<Array<{ extensionId: string; extensionName: string; id: string; title: string; icon: string | null; placement: 'nav' | 'job' }>> {
        const out: Array<{ extensionId: string; extensionName: string; id: string; title: string; icon: string | null; placement: 'nav' | 'job' }> = [];
        for (const plugin of this.extensions()) {
            const id = plugin.manifest.id;
            if (!(await this.registry.isEnabled(id)) || !(await this.effective(plugin)).includes('ui')) continue;
            for (const panel of plugin.panels ?? []) out.push({ extensionId: id, extensionName: plugin.manifest.name, id: panel.id, title: panel.title, icon: panel.icon ?? null, placement: panel.placement });
        }
        return out;
    }

    /** The HTML of a panel for a viewer. Throws Nest HTTP exceptions (the caller is a controller). */
    async renderPanel(pluginId: string, panelId: string, request: ExtensionPanelRequest): Promise<string> {
        const plugin = this.require(pluginId);
        if (!plugin.renderPanel || !(plugin.panels ?? []).some((panel) => panel.id === panelId)) throw new NotFoundException('Unknown panel');
        if (!(await this.registry.isEnabled(pluginId)) || !(await this.effective(plugin)).includes('ui')) throw new NotFoundException('Unknown panel');
        const ctx = await this.context(plugin);
        const { html } = await withTimeout(() => plugin.renderPanel!(ctx, panelId, request), PANEL_TIMEOUT_MS, 'renderPanel()');
        if (typeof html !== 'string') throw new BadRequestException('The panel returned no HTML');
        if (Buffer.byteLength(html, 'utf8') > PANEL_MAX_HTML_BYTES) throw new BadRequestException('The panel is larger than 1 MB');
        return html;
    }
}
