import { Injectable, NotFoundException } from '@nestjs/common';
import { provides, type WorkDimension } from '@agent-platform/plugin-sdk';
import type { AgentScopedSettingRow } from '@/config/drizzle/schema';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { AgentScopedSettingsRepository } from '../repositories/agent-scoped-settings.repository';
import { cleanOverrides, REPOSITORY_DIMENSION, resolveSettings, type ResolvedSettings, type ScopedSetting, type SettingsOverrides, type WorkSubject } from '../utils/scoped-settings';

export interface ScopedSettingInput {
    name?: string;
    enabled?: boolean;
    position?: number;
    dimension: string;
    sourcePlugin?: string | null;
    pattern?: string;
    overrides: unknown;
}

/** What every platform has when it declares nothing: the work scope itself. */
const DEFAULT_DIMENSIONS: readonly WorkDimension[] = [{ id: 'project', label: 'Project', hint: 'The place the work comes from.', example: 'acme/portal', rank: 20 }];

/** The code repository: a dimension of every job, on whichever platform hosts the code. */
export const REPOSITORY: WorkDimension = { id: REPOSITORY_DIMENSION, label: 'Code repository', hint: 'The repository the change is made in, whatever tracks the work.', example: 'acme/admin-api', rank: 25 };

const toRule = (row: AgentScopedSettingRow): ScopedSetting => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    position: row.position,
    // The column kept its first name; the value is the dimension id.
    dimension: row.level,
    sourcePlugin: row.sourcePlugin,
    pattern: row.pattern,
    overrides: cleanOverrides(row.overrides),
});

const MAX_VALUES = 100;

/** Settings for one project, board, epic, repository… of a platform, layered over the repository configuration when a job runs. */
@Injectable()
export class ScopedSettingsService {
    constructor(
        private readonly repository: AgentScopedSettingsRepository,
        private readonly registry: PluginRegistry,
    ) {}

    listRows(): Promise<AgentScopedSettingRow[]> {
        return this.repository.list();
    }

    private values(input: ScopedSettingInput) {
        return {
            name: input.name?.trim() ?? '',
            enabled: input.enabled ?? true,
            position: input.position ?? 0,
            level: input.dimension,
            sourcePlugin: input.sourcePlugin || null,
            pattern: input.pattern?.trim() || '*',
            overrides: cleanOverrides(input.overrides) as Record<string, unknown>,
        };
    }

    async create(input: ScopedSettingInput, actor: string): Promise<AgentScopedSettingRow> {
        return await this.repository.create({ ...this.values(input), updatedBy: actor });
    }

    async update(id: string, input: ScopedSettingInput, actor: string): Promise<AgentScopedSettingRow> {
        const row = await this.repository.update(id, { ...this.values(input), updatedBy: actor });
        if (!row) throw new NotFoundException('Scoped setting not found');
        return row;
    }

    remove(id: string): Promise<boolean> {
        return this.repository.remove(id);
    }

    /** The dimensions of one platform's work, in its own words; a platform that declares none has the project. */
    private async dimensionsOf(platform: string): Promise<readonly WorkDimension[] | null> {
        try {
            const { facet } = await this.registry.workSource(platform);
            return facet.dimensions?.length ? facet.dimensions : DEFAULT_DIMENSIONS;
        } catch {
            return null;
        }
    }

    /** What settings can be scoped to: each enabled platform's dimensions, and the code repository. */
    async dimensions(): Promise<{ platforms: Array<{ id: string; name: string; dimensions: WorkDimension[] }>; code: WorkDimension }> {
        const platforms: Array<{ id: string; name: string; dimensions: WorkDimension[] }> = [];
        for (const { plugin } of this.registry.platforms()) {
            if (!provides(plugin, 'work-source')) continue;
            const dimensions = await this.dimensionsOf(plugin.manifest.id);
            if (dimensions) platforms.push({ id: plugin.manifest.id, name: plugin.manifest.name, dimensions: [...dimensions].sort((a, b) => a.rank - b.rank) });
        }
        return { platforms, code: REPOSITORY };
    }

    /** Values for a picker: what the platform knows for a dimension (narrowed to `scope` where it matters), filtered by what was typed. */
    async valuesFor(input: { platform: string; dimension: string; scope?: string; query?: string }): Promise<Array<{ value: string; label?: string }>> {
        let found: Array<{ value: string; label?: string }> = [];
        try {
            if (input.dimension === REPOSITORY_DIMENSION) {
                const hosts = input.platform ? [input.platform] : this.registry.platforms().filter(({ plugin }) => provides(plugin, 'code-host')).map(({ plugin }) => plugin.manifest.id);
                for (const id of hosts) {
                    try {
                        const host = await this.registry.codeHost(id);
                        found.push(...(await host.facet.listRepositories(host.ctx)).map((repo) => ({ value: repo.fullName })));
                    } catch {
                        // A platform that is down offers nothing; the others still do.
                    }
                }
            } else {
                const { facet, ctx } = await this.registry.workSource(input.platform);
                if (facet.dimensionValues) found = await facet.dimensionValues(ctx, input.dimension, input.scope);
                else if (input.dimension === 'project') found = (await facet.listScopes(ctx)).map((scope) => ({ value: scope.id }));
            }
        } catch {
            found = [];
        }
        const needle = input.query?.trim().toLowerCase();
        const unique = new Map<string, { value: string; label?: string }>();
        for (const entry of found) if (entry.value && !unique.has(entry.value)) unique.set(entry.value, entry);
        return [...unique.values()]
            .filter((entry) => !needle || entry.value.toLowerCase().includes(needle) || (entry.label ?? '').toLowerCase().includes(needle))
            .slice(0, MAX_VALUES);
    }

    /** The platform's own ranks (broad to specific) for its dimensions; empty when it declares none. */
    private async ranksOf(platform: string): Promise<Record<string, number>> {
        const dimensions = await this.dimensionsOf(platform);
        return Object.fromEntries((dimensions ?? []).map((dimension) => [dimension.id, dimension.rank]));
    }

    /** What applies to this piece of work. Never throws: a database hiccup must not stop a job, it just runs on the repository's own settings. */
    async resolve(subject: WorkSubject): Promise<ResolvedSettings> {
        try {
            return resolveSettings((await this.repository.list()).map(toRule), subject, await this.ranksOf(subject.sourcePlugin));
        } catch {
            return { overrides: {} as SettingsOverrides, applied: [] };
        }
    }
}
