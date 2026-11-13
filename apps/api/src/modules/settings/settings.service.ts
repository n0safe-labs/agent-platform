import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { actorLabel } from '@/core/auth/principal';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { McpService } from '@/modules/mcp/services/mcp.service';
import { AgentCoordinationRepository } from '@/modules/agent-jobs/repositories/agent-coordination.repository';
import { SettingsRepository } from './settings.repository';
import {
    SETTINGS,
    SETTING_GROUPS,
    findSetting,
    isSame,
    isValidScope,
    requirementMet,
    resolveSetting,
    scopeAllowed,
    shapeMcpOptions,
    shapeModelOptions,
    shapeProjectOptions,
    shapeProviderOptions,
    validateSetting,
    type OptionsFrom,
    type Resolved,
    type SettingDefinition,
    type SettingOption,
    type SettingSource,
    type SettingValue,
} from './settings-registry';

const CACHE_MS = 30_000;
const OPTIONS_CACHE_MS = 60_000;
const OPTIONS_TIMEOUT_MS = 6_000;
const GLOBAL = 'global';

/** A stored value as the store knows it: per `key` and scope. */
type Stored = Map<string, { value: SettingValue; updatedBy: string | null; updatedAt: Date }>;
const slot = (key: string, scope: string) => `${key}\u0000${scope}`;

export interface SettingView {
    key: string;
    group: string;
    label: string;
    help: string;
    type: SettingDefinition['type'];
    value: SettingValue;
    source: SettingSource;
    inherited: Resolved;
    default: SettingValue;
    env: string | null;
    envSet: boolean;
    scopes: Array<'global' | 'project'>;
    requires: { key: string; label: string; hint: string; met: boolean } | null;
    options: SettingOption[] | null;
    optionsError: string | null;
    number: { min: number; max: number; step: number; unit: string | null } | null;
    list: { itemHint: string | null; maxItems: number; suggestions: string[] } | null;
    allowEmpty: boolean;
    updatedBy: string | null;
    updatedAt: string | null;
}

const withTimeout = async <T>(work: Promise<T>, ms: number): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timed out')), ms)))]);
    } finally {
        if (timer) clearTimeout(timer);
    }
};

/**
 * The central settings store. `get` resolves project -> global -> env -> default and says where the value came from;
 * `getValue` is the cached convenience for services that just need the value. Other modules import `SettingsModule`.
 */
@Injectable()
export class SettingsService {
    private readonly logger = new Logger(SettingsService.name);
    private readonly cache = new Map<string, { at: number; value: SettingValue }>();
    private readonly optionsCache = new Map<string, { at: number; options: SettingOption[]; error: string | null }>();

    constructor(
        private readonly repository: SettingsRepository,
        private readonly coordination: AgentCoordinationRepository,
        private readonly registry: PluginRegistry,
        private readonly mcp: McpService,
    ) {}

    // ------------------------------------------------------------------ reading

    private definition(key: string): SettingDefinition {
        const definition = findSetting(key);
        if (!definition) throw new BadRequestException(`Unknown setting "${key}"`);
        return definition;
    }

    private checkScope(definition: SettingDefinition, scope: string): void {
        if (!isValidScope(scope)) throw new BadRequestException('The scope must be "global" or "<platform>:<project>"');
        if (!scopeAllowed(definition, scope)) throw new BadRequestException(`"${definition.label}" can only be set for everything, not per project`);
    }

    /** Every stored value, with the orchestrator's own table folded in as a global value. */
    private async load(): Promise<Stored> {
        const stored: Stored = new Map();
        for (const row of await this.repository.list()) stored.set(slot(row.key, row.scope), { value: row.value, updatedBy: row.updatedBy, updatedAt: row.updatedAt });
        const mode = await this.coordination.mode().catch(() => null);
        if (mode) stored.set(slot('orchestrator.mode', GLOBAL), { value: mode, updatedBy: null, updatedAt: new Date(0) });
        return stored;
    }

    private resolveIn(definition: SettingDefinition, scope: string, stored: Stored): Resolved {
        return resolveSetting(definition, {
            projectValue: scope === GLOBAL ? undefined : stored.get(slot(definition.key, scope))?.value,
            globalValue: stored.get(slot(definition.key, GLOBAL))?.value,
            envRaw: definition.env ? process.env[definition.env] : undefined,
        });
    }

    /** The effective value with its provenance. */
    async get(key: string, scope: string = GLOBAL): Promise<Resolved> {
        const definition = this.definition(key);
        if (!isValidScope(scope)) throw new BadRequestException('The scope must be "global" or "<platform>:<project>"');
        return this.resolveIn(definition, scope, await this.load());
    }

    /** The effective value, cached for 30 seconds (a write clears the cache). Never throws for a known key: a store failure yields env/default. */
    async getValue<T extends SettingValue = SettingValue>(key: string, scope: string = GLOBAL): Promise<T> {
        const definition = this.definition(key);
        const id = slot(key, scope);
        const hit = this.cache.get(id);
        if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
        let value: SettingValue;
        try {
            value = (await this.get(key, scope)).value;
        } catch (error) {
            this.logger.warn(`settings store unavailable for ${key}: ${sanitizeError(error)}`);
            value = resolveSetting(definition, { envRaw: definition.env ? process.env[definition.env] : undefined }).value;
        }
        this.cache.set(id, { at: Date.now(), value });
        return value as T;
    }

    // ------------------------------------------------------------------ options

    private async optionsFor(definition: SettingDefinition, from: OptionsFrom, scope: string, stored: Stored): Promise<{ options: SettingOption[]; error: string | null }> {
        let cacheKey: string = from.from;
        let providerId = '';
        if (from.from === 'models') {
            const providerDefinition = this.definition(from.providerSetting);
            providerId = String(this.resolveIn(providerDefinition, scope, stored).value ?? '');
            cacheKey = `models:${providerId}`;
        }
        const hit = this.optionsCache.get(cacheKey);
        if (hit && Date.now() - hit.at < OPTIONS_CACHE_MS) return { options: hit.options, error: hit.error };
        let options: SettingOption[] = [];
        let error: string | null = null;
        try {
            options = await withTimeout(this.listOptions(from, providerId), OPTIONS_TIMEOUT_MS);
        } catch (failure) {
            error = `Could not list the options for “${definition.label}”: ${sanitizeError(failure).split('\n')[0]}`;
        }
        this.optionsCache.set(cacheKey, { at: Date.now(), options, error });
        return { options, error };
    }

    private async listOptions(from: OptionsFrom, providerId: string): Promise<SettingOption[]> {
        switch (from.from) {
            case 'providers': {
                const providers = [];
                for (const entry of this.registry.list('agent-provider')) {
                    const id = entry.plugin.manifest.id;
                    providers.push({ id, name: entry.plugin.manifest.name, enabled: await this.registry.isEnabled(id).catch(() => false), canChat: 'chat' in entry.plugin && typeof (entry.plugin as { chat?: unknown }).chat === 'function' });
                }
                return shapeProviderOptions(providers);
            }
            case 'models': {
                if (!providerId) return [];
                const { plugin, ctx } = await this.registry.agentProvider(providerId);
                return shapeModelOptions(await plugin.models(ctx));
            }
            case 'mcpServers':
                return shapeMcpOptions(await this.mcp.list());
            case 'projects':
                return (await this.listProjects()).options;
        }
    }

    /** Projects of every enabled platform that has them; one failing platform does not hide the others. */
    private async listProjects(): Promise<{ options: SettingOption[]; error: string | null }> {
        const projects: Array<{ platform: string; platformName: string; id: string; title: string }> = [];
        const problems: string[] = [];
        try {
            for (const { plugin, ctx } of await this.registry.enabledWith('work-source')) {
                if (!plugin.workSource?.listProjects) continue;
                try {
                    for (const project of await plugin.workSource.listProjects(ctx)) projects.push({ platform: plugin.manifest.id, platformName: plugin.manifest.name, id: project.id, title: project.title });
                } catch (error) {
                    problems.push(`${plugin.manifest.name}: ${sanitizeError(error).split('\n')[0]}`);
                }
            }
        } catch (error) {
            problems.push(sanitizeError(error).split('\n')[0] ?? 'failed');
        }
        return { options: shapeProjectOptions(projects), error: problems.length ? `Could not list projects. ${problems.join('; ')}` : null };
    }

    // ------------------------------------------------------------------ views

    private async view(definition: SettingDefinition, scope: string, stored: Stored): Promise<SettingView> {
        const effective = this.resolveIn(definition, scope, stored);
        // What a reset would give: the same resolution without this scope's own value.
        const inherited = scope === GLOBAL ? resolveSetting(definition, { envRaw: definition.env ? process.env[definition.env] : undefined }) : this.resolveIn(definition, GLOBAL, stored);
        let options: SettingOption[] | null = null;
        let optionsError: string | null = null;
        if (Array.isArray(definition.options)) options = definition.options;
        else if (definition.options) {
            const resolved = await this.optionsFor(definition, definition.options, scope, stored);
            options = resolved.options;
            optionsError = resolved.error;
        }
        let requires: SettingView['requires'] = null;
        if (definition.requires) {
            const dependency = this.definition(definition.requires.key);
            requires = { key: dependency.key, label: dependency.label, hint: definition.requires.hint, met: requirementMet(definition.requires, this.resolveIn(dependency, scope, stored).value) };
        }
        const own = stored.get(slot(definition.key, scope));
        return {
            key: definition.key,
            group: definition.group,
            label: definition.label,
            help: definition.help,
            type: definition.type,
            value: effective.value,
            source: effective.source,
            inherited,
            default: definition.default,
            env: definition.env ?? null,
            envSet: Boolean(definition.env && process.env[definition.env]?.trim()),
            scopes: definition.scopes,
            requires,
            options,
            optionsError,
            number: definition.type === 'number' ? { min: definition.min ?? 0, max: definition.max ?? Number.MAX_SAFE_INTEGER, step: definition.step ?? 1, unit: definition.unit ?? null } : null,
            list: definition.type === 'list' ? { itemHint: definition.itemHint ?? null, maxItems: definition.maxItems ?? 100, suggestions: definition.suggestions ?? [] } : null,
            allowEmpty: Boolean(definition.allowEmpty),
            updatedBy: own?.updatedBy ?? null,
            updatedAt: own && own.updatedAt.getTime() > 0 ? own.updatedAt.toISOString() : null,
        };
    }

    /** Every definition for the dashboard, grouped. In a project scope, settings that are global-only keep their global value. */
    async overview(scope: string = GLOBAL) {
        if (!isValidScope(scope)) throw new BadRequestException('The scope must be "global" or "<platform>:<project>"');
        const stored = await this.load();
        const groups = [];
        for (const name of SETTING_GROUPS) {
            const settings = [];
            for (const definition of SETTINGS.filter((entry) => entry.group === name)) settings.push(await this.view(definition, scope, stored));
            if (settings.length) groups.push({ name, settings });
        }
        const projects = await this.listProjects();
        return { scope, groups, projects: projects.options, projectsError: projects.error };
    }

    async viewOf(key: string, scope: string = GLOBAL): Promise<SettingView> {
        return await this.view(this.definition(key), scope, await this.load());
    }

    async audit(limit = 30) {
        const rows = await this.repository.listAudit(Math.max(1, Math.min(200, limit)));
        return rows.map((row) => ({
            id: row.id,
            key: row.key,
            label: findSetting(row.key)?.label ?? row.key,
            scope: row.scope,
            old: row.old ?? null,
            new: row.new ?? null,
            actor: row.actor,
            at: row.at.toISOString(),
        }));
    }

    // ------------------------------------------------------------------ writing

    /** Validate and store a value; records who changed what. Returns the setting as it now reads. */
    async set(key: string, scope: string | undefined, value: unknown, actor: string = actorLabel()): Promise<SettingView> {
        const target = scope || GLOBAL;
        const definition = this.definition(key);
        this.checkScope(definition, target);
        const stored = await this.load();
        let dynamic: string[] | undefined;
        if (definition.options && !Array.isArray(definition.options)) {
            const resolved = await this.optionsFor(definition, definition.options, target, stored);
            // A failed lookup must not stop an operator saving a value they know is right; an empty list proves nothing either.
            if (!resolved.error && resolved.options.length) dynamic = resolved.options.map((option) => option.value);
        }
        const checked = validateSetting(definition, value, dynamic);
        if (!checked.ok) throw new BadRequestException(`${definition.label}: ${checked.message}`);
        const old = stored.get(slot(key, target))?.value ?? null;
        if (old === null || !isSame(old, checked.value)) {
            if (definition.storage === 'orchestrator-mode') {
                await this.coordination.setMode(String(checked.value), actor);
                await this.repository.audit({ key, scope: target, old, new: checked.value, actor });
            } else {
                await this.repository.upsert(key, target, checked.value, actor, old);
            }
            this.invalidate();
        }
        return await this.viewOf(key, target);
    }

    /** Remove the value set at this scope, so the inherited one (global, environment or default) applies again. */
    async reset(key: string, scope: string | undefined, actor: string = actorLabel()): Promise<SettingView> {
        const target = scope || GLOBAL;
        const definition = this.definition(key);
        this.checkScope(definition, target);
        const old = (await this.load()).get(slot(key, target))?.value ?? null;
        if (old !== null) {
            if (definition.storage === 'orchestrator-mode') {
                await this.repository.clearOrchestratorMode();
                await this.repository.audit({ key, scope: target, old, new: null, actor });
            } else {
                await this.repository.remove(key, target, actor, old);
            }
            this.invalidate();
        }
        return await this.viewOf(key, target);
    }

    invalidate(): void {
        this.cache.clear();
    }
}
