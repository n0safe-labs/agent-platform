import { z } from 'zod';
import type { ConfigurationDocument, ConfigurationSectionName } from '@agent-platform/api-contracts/modules/platform-export';

/**
 * Pure configuration-import logic: version gate, recursive secret scrubbing, and the create/update/skip plan. The
 * service feeds it what the database holds; nothing here touches Nest or SQL, so every rule is testable.
 */

export const SUPPORTED_SCHEMA_VERSIONS = [1] as const;

export const SECTION_LABELS: Record<ConfigurationSectionName, string> = {
    projects: 'Projects',
    bindings: 'Bindings',
    policies: 'Policies and routing',
    schedules: 'Schedules',
    automations: 'Automations',
    actions: 'Actions',
    knowledge: 'Knowledge sources',
    settings: 'Settings',
};

/** A field name that says it holds a secret. */
const SECRET_KEY = /(secret|token|passw|credential|api[-_]?key|private[-_]?key|access[-_]?key|authorization|cookie|bearer|session[-_]?key|webhook[-_]?url)/i;
/** A value that is shaped like a credential, whatever its field is called. */
const SECRET_VALUE =
    /^(gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,}|Bearer\s+\S+|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

export class UnsupportedSchemaVersionError extends Error {
    constructor(readonly version: number) {
        super(`Unsupported configuration schema version ${version}. This server reads ${SUPPORTED_SCHEMA_VERSIONS.join(', ')}.`);
        this.name = 'UnsupportedSchemaVersionError';
    }
}

export function assertSupportedVersion(version: number): void {
    if (!(SUPPORTED_SCHEMA_VERSIONS as readonly number[]).includes(version)) throw new UnsupportedSchemaVersionError(version);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Remove anything secret-shaped, recursively, by field name or by value. Object fields are dropped; array entries are
 * dropped too. Returns the paths (item-relative) so an export can say what it withheld and an import can say why a
 * record differs from what was written.
 */
export function scrubSecrets(input: unknown, path = ''): { value: unknown; redacted: string[] } {
    if (Array.isArray(input)) {
        const redacted: string[] = [];
        const value: unknown[] = [];
        input.forEach((entry, index) => {
            const here = `${path}[${index}]`;
            if (typeof entry === 'string' && SECRET_VALUE.test(entry)) {
                redacted.push(here);
                return;
            }
            const nested = scrubSecrets(entry, here);
            redacted.push(...nested.redacted);
            value.push(nested.value);
        });
        return { value, redacted };
    }
    if (!isPlainObject(input)) return { value: input, redacted: [] };
    const value: Record<string, unknown> = {};
    const redacted: string[] = [];
    for (const [key, entry] of Object.entries(input)) {
        const here = path ? `${path}.${key}` : key;
        if (SECRET_KEY.test(key) || (typeof entry === 'string' && SECRET_VALUE.test(entry))) {
            redacted.push(here);
            continue;
        }
        const nested = scrubSecrets(entry, here);
        value[key] = nested.value;
        redacted.push(...nested.redacted);
    }
    return { value, redacted };
}

// --------------------------------------------------------------------------- importable shapes

const bindingData = z
    .object({
        sourcePlugin: z.string().min(1),
        sourceScope: z.string().min(1),
        codePlugin: z.string().min(1),
        codeRepository: z.string().min(1),
        baseBranch: z.string().nullable(),
        enabled: z.boolean(),
    })
    .strict();

const scheduleData = z
    .object({
        name: z.string().min(1),
        scope: z.string().nullable(),
        repository: z.string().nullable(),
        cron: z.string().min(1),
        timezone: z.string().min(1),
        mode: z.string().min(1),
        target: z.record(z.string(), z.unknown()),
        instruction: z.string().nullable(),
        environment: z.string().nullable(),
        playbookId: z.string().nullable(),
        variables: z.record(z.string(), z.string()),
        enabled: z.boolean(),
        overlap: z.string().min(1),
    })
    .strict();

const actionData = z
    .object({
        slug: z.string().min(1),
        name: z.string().min(1),
        description: z.string(),
        category: z.string(),
        icon: z.string().nullable(),
        mode: z.string().min(1),
        instruction: z.string(),
        variables: z.array(z.unknown()),
        targetVariable: z.string().nullable(),
        environmentVariable: z.string().nullable(),
        scope: z.string().min(1),
        enabled: z.boolean(),
    })
    .strict();

const knowledgeData = z
    .object({
        scope: z.string().min(1),
        name: z.string().min(1),
        kind: z.string().min(1),
        plugin: z.string().nullable(),
        config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])),
        enabled: z.boolean(),
        live: z.boolean(),
        intervalHours: z.number().int(),
    })
    .strict();

const settingData = z.object({
    key: z.string().min(1),
    scope: z.string().min(1),
    value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
    /** Present in an export; only `value` is ever written. */
    source: z.string().optional(),
    stored: z.boolean().optional(),
});

interface SectionSpec {
    parse: (value: unknown) => Record<string, unknown>;
    key: (data: Record<string, unknown>) => string;
    /** Fields compared on update; everything else is informational (a default, a provenance). */
    compare?: string[];
    /** A record that should never be written (an inherited setting, for example), with the reason. */
    skip?: (data: Record<string, unknown>) => string | null;
}

const bindingsSpec: SectionSpec = {
    parse: (value) => bindingData.parse(value) as Record<string, unknown>,
    key: (data) => `${String(data.sourcePlugin)}:${String(data.sourceScope)}`,
};
const schedulesSpec: SectionSpec = {
    parse: (value) => scheduleData.parse(value) as Record<string, unknown>,
    key: (data) => `${String(data.scope ?? data.repository ?? 'global')}::${String(data.name)}`,
};
const actionsSpec: SectionSpec = {
    parse: (value) => actionData.parse(value) as Record<string, unknown>,
    key: (data) => String(data.slug),
};
const knowledgeSpec: SectionSpec = {
    parse: (value) => knowledgeData.parse(value) as Record<string, unknown>,
    key: (data) => `${String(data.scope)}::${String(data.name)}`,
};
const settingsSpec: SectionSpec = {
    parse: (value) => settingData.parse(value) as Record<string, unknown>,
    key: (data) => `${String(data.scope)}/${String(data.key)}`,
    compare: ['value'],
    skip: (data) => (data.stored === false ? 'Not stored: this value comes from the environment or the built-in default.' : null),
};

/** Sections this server can write; the rest are exported for review. */
export const IMPORT_SPECS: Partial<Record<ConfigurationSectionName, SectionSpec>> = {
    bindings: bindingsSpec,
    schedules: schedulesSpec,
    actions: actionsSpec,
    knowledge: knowledgeSpec,
    settings: settingsSpec,
};

/** Existing records per section, already projected to the import shape, keyed by the same identity. */
export type ExistingConfiguration = Partial<Record<ConfigurationSectionName, Record<string, Record<string, unknown>>>>;

export interface PlannedItem {
    key: string;
    label: string;
    action: 'create' | 'update' | 'skip';
    changes: Array<{ field: string; from: unknown; to: unknown }>;
    reason: string | null;
    redacted: string[];
    /** The scrubbed data a write would use; never leaves the server in the plan response. */
    data: Record<string, unknown>;
}

export interface PlannedSection {
    name: ConfigurationSectionName;
    label: string;
    importable: boolean;
    note: string | null;
    counts: { create: number; update: number; skip: number };
    items: PlannedItem[];
    /** Review-only sections keep their item count for the panel without listing every record. */
    exported: number;
}

export interface ImportPlanInternal {
    schemaVersion: number;
    sections: PlannedSection[];
    totals: { create: number; update: number; skip: number };
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * Turn a document into what an import would do. Unknown versions are refused before anything is compared; invalid or
 * unchanged records are skipped with the reason, and secrets are scrubbed before they are even looked at.
 */
export function buildImportPlan(document: ConfigurationDocument, existing: ExistingConfiguration): ImportPlanInternal {
    assertSupportedVersion(document.schemaVersion);
    const sections: PlannedSection[] = [];

    for (const section of document.sections) {
        const spec = IMPORT_SPECS[section.name];
        if (!spec) {
            sections.push({
                name: section.name,
                label: section.label || SECTION_LABELS[section.name],
                importable: false,
                note: 'Exported for review; this server does not import this section. Change these by hand.',
                counts: { create: 0, update: 0, skip: 0 },
                items: [],
                exported: section.items.length,
            });
            continue;
        }

        const counts = { create: 0, update: 0, skip: 0 };
        const items: PlannedItem[] = [];
        const known = existing[section.name] ?? {};
        for (const item of section.items) {
            const scrubbed = scrubSecrets(item.data);
            let data: Record<string, unknown>;
            try {
                data = spec.parse(scrubbed.value);
            } catch {
                counts.skip += 1;
                items.push({ key: item.key, label: item.label, action: 'skip', changes: [], reason: 'Does not match this server’s import shape.', redacted: scrubbed.redacted, data: {} });
                continue;
            }
            const key = spec.key(data);
            const current = known[key];
            const label = item.label || key;
            const refusal = spec.skip?.(data) ?? null;
            if (refusal) {
                counts.skip += 1;
                items.push({ key, label, action: 'skip', changes: [], reason: refusal, redacted: scrubbed.redacted, data });
                continue;
            }
            if (!current) {
                counts.create += 1;
                items.push({ key, label, action: 'create', changes: [], reason: null, redacted: scrubbed.redacted, data });
                continue;
            }
            const fields = spec.compare ?? Object.keys(data);
            const changes = fields.filter((field) => !same(current[field], data[field])).map((field) => ({ field, from: current[field], to: data[field] }));
            const reason = changes.length ? null : scrubbed.redacted.length ? 'Nothing to change; its secret fields were withheld.' : 'Already up to date.';
            const action = changes.length ? 'update' : 'skip';
            counts[action] += 1;
            items.push({ key, label, action, changes, reason, redacted: scrubbed.redacted, data });
        }
        sections.push({ name: section.name, label: section.label || SECTION_LABELS[section.name], importable: true, note: null, counts, items, exported: section.items.length });
    }

    const totals = sections.reduce(
        (sum, section) => ({ create: sum.create + section.counts.create, update: sum.update + section.counts.update, skip: sum.skip + section.counts.skip }),
        { create: 0, update: 0, skip: 0 },
    );
    return { schemaVersion: document.schemaVersion, sections, totals };
}

/** Write only what the plan says would change. Review-only sections and skips are never passed to the writer. */
export async function applyImportPlan(
    plan: ImportPlanInternal,
    write: (section: ConfigurationSectionName, action: 'create' | 'update', key: string, data: Record<string, unknown>) => Promise<void>,
): Promise<{ created: number; updated: number; skipped: number }> {
    let created = 0;
    let updated = 0;
    let skipped = 0;
    for (const section of plan.sections) {
        if (!section.importable) continue;
        for (const item of section.items) {
            if (item.action === 'skip') {
                skipped += 1;
                continue;
            }
            await write(section.name, item.action, item.key, item.data);
            if (item.action === 'create') created += 1;
            else updated += 1;
        }
    }
    return { created, updated, skipped };
}
