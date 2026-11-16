import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import {
    agentBindings,
    agentKnowledgeSources,
    agentPlatformLinks,
    agentPlatformSettings,
    agentPlaybooks,
    agentProjectPolicies,
    agentProviderRules,
    agentRepositoryConfigs,
    agentSchedules,
    agentScopedSettings,
} from '@/config/drizzle/schema';
import type {
    ConfigurationItem,
    ConfigurationSection,
    ConfigurationSectionName,
} from '@agent-platform/api-contracts/modules/platform-export';
import type { PlaybookVariableDef } from '@/config/drizzle/schema';
import { SECTION_LABELS, scrubSecrets, type ExistingConfiguration } from './platform-export.logic';

const note = {
    policies: 'Exported for review. Change policies through their own screens; this import does not write them.',
    automations: 'Derived from each project’s trigger settings; review only.',
    settings: 'Effective global values with their provenance. Import writes only values that are actually stored.',
};

/** JSON-shaped copy: dates become ISO strings and undefined disappears, exactly what a downloaded file holds. */
const json = (value: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
const without = (row: Record<string, unknown>, ...keys: string[]): Record<string, unknown> => {
    const copy = { ...row };
    for (const key of keys) delete copy[key];
    return copy;
};

const scheduleData = (row: typeof agentSchedules.$inferSelect): Record<string, unknown> => ({
    name: row.name,
    scope: row.scope,
    repository: row.repository,
    cron: row.cron,
    timezone: row.timezone,
    mode: row.mode,
    target: json(row.target),
    instruction: row.instruction,
    environment: row.environment,
    playbookId: row.playbookId,
    variables: { ...row.variables },
    enabled: row.enabled,
    overlap: row.overlap,
});

const actionData = (row: typeof agentPlaybooks.$inferSelect): Record<string, unknown> => ({
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    icon: row.icon,
    mode: row.mode,
    instruction: row.instruction,
    variables: json(row.variables),
    targetVariable: row.targetVariable,
    environmentVariable: row.environmentVariable,
    scope: row.scope,
    enabled: row.enabled,
});

const knowledgeData = (row: typeof agentKnowledgeSources.$inferSelect): Record<string, unknown> => ({
    scope: row.scope,
    name: row.name,
    kind: row.kind,
    plugin: row.plugin,
    config: json(row.config),
    enabled: row.enabled,
    live: row.live,
    intervalHours: row.intervalHours,
});

const bindingData = (row: typeof agentBindings.$inferSelect): Record<string, unknown> => ({
    sourcePlugin: row.sourcePlugin,
    sourceScope: row.sourceScope,
    codePlugin: row.codePlugin,
    codeRepository: row.codeRepository,
    baseBranch: row.baseBranch,
    enabled: row.enabled,
});

const str = (data: Record<string, unknown>, key: string): string => String(data[key]);
const nullableStr = (data: Record<string, unknown>, key: string): string | null => (typeof data[key] === 'string' ? (data[key] as string) : null);

/**
 * Reads every configuration table for the export and writes the importable ones back. Project, policy and automation
 * sections are read-only on purpose: they encode permissions and are changed through the screens that validate them.
 */
@Injectable()
export class PlatformExportRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    // ------------------------------------------------------------------ export

    private async section(
        name: ConfigurationSectionName,
        importable: boolean,
        items: ConfigurationItem[],
        sectionNote: string | null,
    ): Promise<ConfigurationSection> {
        return { name, label: SECTION_LABELS[name], importable, count: items.length, note: sectionNote, items };
    }

    /** Every section except settings (the service fills that one, since it needs effective-value resolution). */
    async document(): Promise<{ sections: ConfigurationSection[]; redacted: string[] }> {
        const [projects, bindings, projectPolicies, rules, scoped, links, schedules, playbooks, knowledge] = await Promise.all([
            this.db.select().from(agentRepositoryConfigs),
            this.db.select().from(agentBindings),
            this.db.select().from(agentProjectPolicies),
            this.db.select().from(agentProviderRules),
            this.db.select().from(agentScopedSettings),
            this.db.select().from(agentPlatformLinks),
            this.db.select().from(agentSchedules),
            this.db.select().from(agentPlaybooks),
            this.db.select().from(agentKnowledgeSources),
        ]);

        const projectItems: ConfigurationItem[] = projects.map((row) => ({
            key: `${row.sourcePlugin}:${row.repositoryFullName}`,
            label: row.repositoryFullName,
            data: without(json(row), 'id', 'createdAt', 'updatedAt', 'updatedBy'),
        }));
        const policyItems: ConfigurationItem[] = [
            ...projectPolicies.map((row) => ({ key: `project-policy:${row.projectId}`, label: row.title, data: { type: 'project-policy', ...without(json(row), 'createdAt', 'updatedAt', 'updatedBy') } })),
            ...rules.map((row) => ({ key: `routing:${row.id}`, label: row.name || 'Routing rule', data: { type: 'routing', ...without(json(row), 'id', 'createdAt', 'updatedAt', 'updatedBy') } })),
            ...scoped.map((row) => ({ key: `scoped-setting:${row.id}`, label: row.name || `${row.level} override`, data: { type: 'scoped-setting', ...without(json(row), 'id', 'createdAt', 'updatedAt', 'updatedBy') } })),
            ...links.map((row) => ({ key: `link:${row.id}`, label: row.name || 'Platform link', data: { type: 'platform-link', ...without(json(row), 'id', 'createdAt', 'updatedAt', 'updatedBy') } })),
        ];
        const automationItems: ConfigurationItem[] = projects.map((row) => ({
            key: `${row.sourcePlugin}:${row.repositoryFullName}`,
            label: row.repositoryFullName,
            data: {
                enabled: row.enabled,
                triggerLabel: row.triggerLabel,
                triggerOnIssueOpened: row.triggerOnIssueOpened,
                commentCommand: row.commentCommand,
                allowedActors: [...(row.allowedActors ?? [])],
                mentionHandles: [...(row.mentionHandles ?? [])],
                autoReviewPullRequests: row.autoReviewPullRequests,
                followReplies: row.followReplies,
                targetKinds: [...row.targetKinds],
                requireLabels: [...row.requireLabels],
                blockLabels: [...row.blockLabels],
                dailyJobLimit: row.dailyJobLimit,
                monthlyJobLimit: row.monthlyJobLimit,
                allowedProviders: [...row.allowedProviders],
                allowedModels: [...row.allowedModels],
            },
        }));

        const sections = await Promise.all([
            this.section('projects', false, projectItems, null),
            this.section(
                'bindings',
                true,
                bindings.map((row) => ({ key: `${row.sourcePlugin}:${row.sourceScope}`, label: `${row.sourcePlugin}:${row.sourceScope}`, data: bindingData(row) })),
                null,
            ),
            this.section('policies', false, policyItems, note.policies),
            this.section(
                'schedules',
                true,
                schedules.map((row) => ({ key: `${row.scope ?? row.repository ?? 'global'}::${row.name}`, label: row.name, data: scheduleData(row) })),
                null,
            ),
            this.section('automations', false, automationItems, note.automations),
            this.section('actions', true, playbooks.map((row) => ({ key: row.slug, label: row.name, data: actionData(row) })), null),
            this.section('knowledge', true, knowledge.map((row) => ({ key: `${row.scope}::${row.name}`, label: row.name, data: knowledgeData(row) })), null),
        ]);

        // Scrub every item; the redacted paths are what the download's `redaction` block reports.
        const redacted: string[] = [];
        for (const section of sections) {
            for (const item of section.items) {
                const scrubbed = scrubSecrets(item.data);
                item.data = scrubbed.value as Record<string, unknown>;
                redacted.push(...scrubbed.redacted.map((path) => `${section.name}:${item.key}:${path}`));
            }
        }
        return { sections, redacted };
    }

    /** Current rows, projected to the same shape the import compares against. */
    async existing(): Promise<ExistingConfiguration> {
        const [bindings, schedules, playbooks, knowledge] = await Promise.all([
            this.db.select().from(agentBindings),
            this.db.select().from(agentSchedules),
            this.db.select().from(agentPlaybooks),
            this.db.select().from(agentKnowledgeSources),
        ]);
        const index = <T>(rows: T[], key: (row: T) => string, project: (row: T) => Record<string, unknown>) =>
            Object.fromEntries(rows.map((row) => [key(row), project(row)]));
        return {
            bindings: index(bindings, (row) => `${row.sourcePlugin}:${row.sourceScope}`, bindingData),
            schedules: index(schedules, (row) => `${row.scope ?? row.repository ?? 'global'}::${row.name}`, scheduleData),
            actions: index(playbooks, (row) => row.slug, actionData),
            knowledge: index(knowledge, (row) => `${row.scope}::${row.name}`, knowledgeData),
        };
    }

    /** Stored setting rows, so an import can tell a real override from an inherited default. */
    async storedSettings(): Promise<Array<{ key: string; scope: string; value: unknown }>> {
        return await this.db.select({ key: agentPlatformSettings.key, scope: agentPlatformSettings.scope, value: agentPlatformSettings.value }).from(agentPlatformSettings);
    }

    // ------------------------------------------------------------------ import

    async write(
        section: ConfigurationSectionName,
        action: 'create' | 'update',
        data: Record<string, unknown>,
        actor: string,
        setSetting: (key: string, scope: string, value: unknown) => Promise<void>,
    ): Promise<void> {
        switch (section) {
            case 'bindings':
                return await this.writeBinding(action, data, actor);
            case 'schedules':
                return await this.writeSchedule(action, data, actor);
            case 'actions':
                return await this.writeAction(action, data, actor);
            case 'knowledge':
                return await this.writeKnowledge(action, data);
            case 'settings':
                await setSetting(str(data, 'key'), str(data, 'scope'), data.value);
                return;
        }
    }

    private async writeBinding(action: 'create' | 'update', data: Record<string, unknown>, actor: string): Promise<void> {
        const values = {
            sourcePlugin: str(data, 'sourcePlugin'),
            sourceScope: str(data, 'sourceScope'),
            codePlugin: str(data, 'codePlugin'),
            codeRepository: str(data, 'codeRepository'),
            baseBranch: nullableStr(data, 'baseBranch'),
            enabled: Boolean(data.enabled),
            updatedBy: actor,
        };
        if (action === 'create') {
            await this.db
                .insert(agentBindings)
                .values(values)
                .onConflictDoUpdate({ target: [agentBindings.sourcePlugin, agentBindings.sourceScope], set: { ...values, updatedAt: new Date() } });
            return;
        }
        const rows = await this.db
            .update(agentBindings)
            .set({ ...values, updatedAt: new Date() })
            .where(and(eq(agentBindings.sourcePlugin, values.sourcePlugin), eq(agentBindings.sourceScope, values.sourceScope)))
            .returning({ id: agentBindings.id });
        if (!rows.length) await this.db.insert(agentBindings).values(values);
    }

    private async writeSchedule(action: 'create' | 'update', data: Record<string, unknown>, actor: string): Promise<void> {
        const name = str(data, 'name');
        const scope = nullableStr(data, 'scope');
        const repository = nullableStr(data, 'repository');
        const values = {
            name,
            scope,
            repository,
            cron: str(data, 'cron'),
            timezone: str(data, 'timezone'),
            mode: str(data, 'mode'),
            target: data.target as Record<string, unknown>,
            instruction: nullableStr(data, 'instruction'),
            environment: nullableStr(data, 'environment'),
            playbookId: nullableStr(data, 'playbookId'),
            variables: data.variables as Record<string, string>,
            enabled: Boolean(data.enabled),
            overlap: str(data, 'overlap'),
        };
        if (action === 'create') {
            await this.db.insert(agentSchedules).values({ ...values, createdBy: actor });
            return;
        }
        await this.db
            .update(agentSchedules)
            .set({ ...values, updatedAt: new Date() })
            .where(and(eq(agentSchedules.name, name), scope ? eq(agentSchedules.scope, scope) : isNull(agentSchedules.scope), repository ? eq(agentSchedules.repository, repository) : isNull(agentSchedules.repository)));
    }

    private async writeAction(action: 'create' | 'update', data: Record<string, unknown>, actor: string): Promise<void> {
        const values = {
            slug: str(data, 'slug'),
            name: str(data, 'name'),
            description: String(data.description ?? ''),
            category: String(data.category ?? 'General'),
            icon: nullableStr(data, 'icon'),
            mode: str(data, 'mode'),
            instruction: String(data.instruction ?? ''),
            variables: data.variables as PlaybookVariableDef[],
            targetVariable: nullableStr(data, 'targetVariable'),
            environmentVariable: nullableStr(data, 'environmentVariable'),
            scope: str(data, 'scope'),
            enabled: Boolean(data.enabled),
        };
        if (action === 'create') {
            await this.db
                .insert(agentPlaybooks)
                .values({ ...values, createdBy: actor })
                .onConflictDoUpdate({ target: agentPlaybooks.slug, set: { ...values, updatedAt: new Date() } });
            return;
        }
        await this.db.update(agentPlaybooks).set({ ...values, updatedAt: new Date() }).where(eq(agentPlaybooks.slug, values.slug));
    }

    private async writeKnowledge(action: 'create' | 'update', data: Record<string, unknown>): Promise<void> {
        const scope = str(data, 'scope');
        const name = str(data, 'name');
        const values = {
            scope,
            name,
            kind: str(data, 'kind'),
            plugin: nullableStr(data, 'plugin'),
            config: data.config as Record<string, string | number | boolean | string[]>,
            enabled: Boolean(data.enabled),
            live: Boolean(data.live),
            intervalHours: Number(data.intervalHours),
        };
        if (action === 'create') {
            await this.db.insert(agentKnowledgeSources).values(values);
            return;
        }
        await this.db.update(agentKnowledgeSources).set({ ...values, updatedAt: new Date() }).where(and(eq(agentKnowledgeSources.scope, scope), eq(agentKnowledgeSources.name, name)));
    }
}

export { note as SECTION_NOTES };
