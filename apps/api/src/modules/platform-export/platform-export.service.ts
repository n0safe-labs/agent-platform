import { BadRequestException, Injectable } from '@nestjs/common';
import {
    CONFIGURATION_SCHEMA_VERSION,
    type ConfigurationDocument,
    type ConfigurationItem,
    type ConfigurationSection,
    type ImportPlan,
} from '@agent-platform/api-contracts/modules/platform-export';
import { actorLabel } from '@/core/auth/principal';
import { SettingsService } from '@/modules/settings/settings.service';
import { findSetting, validateSetting } from '@/modules/settings/settings-registry';
import { PlatformExportRepository, SECTION_NOTES } from './platform-export.repository';
import {
    SECTION_LABELS,
    UnsupportedSchemaVersionError,
    applyImportPlan,
    buildImportPlan,
    type ExistingConfiguration,
    type ImportPlanInternal,
    type PlannedSection,
} from './platform-export.logic';

const REDACTION_NOTE =
    'Fields whose name says they hold a secret, and values shaped like a credential, are removed before export and never imported.';

const toContractSection = (section: PlannedSection) => ({
    name: section.name,
    label: section.label,
    importable: section.importable,
    note: section.note,
    counts: section.counts,
    items: section.items.map((item) => ({
        key: item.key,
        label: item.label,
        action: item.action,
        changes: item.changes,
        reason: item.reason,
        redacted: item.redacted,
    })),
});

const toContract = (plan: ImportPlanInternal, document: ConfigurationDocument): ImportPlan => ({
    schemaVersion: plan.schemaVersion,
    sections: plan.sections.map(toContractSection),
    totals: plan.totals,
    redaction: document.redaction,
});

/**
 * Full configuration export and a two-step import (preview, then apply with confirmation). Import is deliberately
 * asymmetric: projects, policies and automations are exported for review but never written, because they encode
 * permissions and need the validation of their own screens.
 */
@Injectable()
export class PlatformExportService {
    constructor(
        private readonly repository: PlatformExportRepository,
        private readonly settings: SettingsService,
    ) {}

    async document(): Promise<ConfigurationDocument> {
        const base = await this.repository.document();
        const settings = await this.settingsSection();
        return {
            schemaVersion: CONFIGURATION_SCHEMA_VERSION,
            generatedAt: new Date().toISOString(),
            sections: [...base.sections, settings.section],
            redaction: { redacted: [...base.redacted, ...settings.redacted], note: REDACTION_NOTE },
        };
    }

    /** Effective global values plus every stored project override; only stored ones can be imported back. */
    private async settingsSection(): Promise<{ section: ConfigurationSection; redacted: string[] }> {
        const items = new Map<string, ConfigurationItem>();
        const add = (key: string, scope: string, value: unknown, source: string) => {
            items.set(`${scope}/${key}`, {
                key: `${scope}/${key}`,
                label: `${key} · ${scope === 'global' ? 'everywhere' : scope}`,
                data: { key, scope, value, source, stored: source === 'global' || source === 'project' },
            });
        };
        try {
            const overview = await this.settings.overview('global');
            for (const group of overview.groups) for (const setting of group.settings) add(setting.key, 'global', setting.value, setting.source);
        } catch {
            // A settings outage must not hide the rest of the export; the section just starts with stored rows.
        }
        for (const row of await this.repository.storedSettings()) {
            if (row.scope === 'global' || items.has(`${row.scope}/${row.key}`)) continue;
            try {
                const view = await this.settings.viewOf(row.key, row.scope);
                add(row.key, row.scope, view.value, view.source);
            } catch {
                // An unknown or removed key is skipped rather than exported as something import would reject.
            }
        }
        return {
            section: { name: 'settings', label: SECTION_LABELS.settings, importable: true, count: items.size, note: SECTION_NOTES.settings, items: [...items.values()] },
            redacted: [],
        };
    }

    private async existing(): Promise<ExistingConfiguration> {
        const settings: Record<string, Record<string, unknown>> = {};
        for (const row of await this.repository.storedSettings()) settings[`${row.scope}/${row.key}`] = { key: row.key, scope: row.scope, value: row.value };
        return { ...(await this.repository.existing()), settings };
    }

    /** Refuse an unknown version before comparing anything; other failures are programming errors. */
    private async plan(document: ConfigurationDocument): Promise<ImportPlanInternal> {
        try {
            const plan = buildImportPlan(document, await this.existing());
            this.rejectUnusableSettings(plan);
            return plan;
        } catch (error) {
            if (error instanceof UnsupportedSchemaVersionError) throw new BadRequestException(error.message);
            throw error;
        }
    }

    /** A setting this server does not know, or a value its type rejects, becomes a skip instead of aborting the import. */
    private rejectUnusableSettings(plan: ImportPlanInternal): void {
        for (const section of plan.sections) {
            if (section.name !== 'settings') continue;
            for (const item of section.items) {
                if (item.action === 'skip' || !item.data.key) continue;
                const definition = findSetting(String(item.data.key));
                const checked = definition ? validateSetting(definition, item.data.value) : { ok: false, message: 'Unknown setting on this server' };
                if (!checked.ok) {
                    const wasCreate = item.action === 'create';
                    const wasUpdate = item.action === 'update';
                    item.action = 'skip';
                    item.reason = checked.message ?? 'Rejected by the setting’s own validation';
                    item.changes = [];
                    if (wasCreate) section.counts.create -= 1;
                    if (wasUpdate) section.counts.update -= 1;
                    section.counts.skip += 1;
                }
            }
        }
        plan.totals = plan.sections.reduce(
            (sum, section) => ({ create: sum.create + section.counts.create, update: sum.update + section.counts.update, skip: sum.skip + section.counts.skip }),
            { create: 0, update: 0, skip: 0 },
        );
    }

    async preview(document: ConfigurationDocument): Promise<ImportPlan> {
        return toContract(await this.plan(document), document);
    }

    async apply(document: ConfigurationDocument, actor: string = actorLabel()): Promise<{ plan: ImportPlan; applied: { created: number; updated: number; skipped: number } }> {
        const plan = await this.plan(document);
        const applied = await applyImportPlan(plan, async (section, action, _key, data) => {
            await this.repository.write(section, action, data, actor, async (key, scope, value) => {
                await this.settings.set(key, scope, value, actor);
            });
        });
        if (plan.sections.some((section) => section.name === 'settings' && section.counts.create + section.counts.update > 0)) this.settings.invalidate();
        return { plan: toContract(plan, document), applied };
    }
}
