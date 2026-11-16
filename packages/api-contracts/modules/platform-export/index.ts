import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * A versioned snapshot of the platform's configuration (projects, bindings, policies, schedules, automations, actions,
 * knowledge metadata and effective settings) with anything secret-shaped withheld. Import previews what would change
 * before anything is written. Routes: /platform-export/*
 */
export const CONFIGURATION_SCHEMA_VERSION = 1;
export const configurationSectionNameSchema = z.enum(['projects', 'bindings', 'policies', 'schedules', 'automations', 'actions', 'knowledge', 'settings']);
export type ConfigurationSectionName = z.infer<typeof configurationSectionNameSchema>;

export const configurationItemSchema = z.object({
    /** Stable identity inside its section (a scope, a slug, `scope/key`...). */
    key: z.string(),
    label: z.string(),
    data: z.record(z.string(), z.unknown()),
});
export type ConfigurationItem = z.infer<typeof configurationItemSchema>;

export const configurationSectionSchema = z.object({
    name: configurationSectionNameSchema,
    label: z.string(),
    /** False when the section is exported for review only; import reports it and changes nothing. */
    importable: z.boolean(),
    count: z.number().int(),
    note: z.string().nullable(),
    items: z.array(configurationItemSchema),
});
export type ConfigurationSection = z.infer<typeof configurationSectionSchema>;

export const configurationDocumentSchema = z.object({
    /** Import refuses anything but the versions the server knows. */
    schemaVersion: z.number().int().positive(),
    generatedAt: z.string(),
    sections: z.array(configurationSectionSchema),
    redaction: z.object({ redacted: z.array(z.string()), note: z.string() }),
});
export type ConfigurationDocument = z.infer<typeof configurationDocumentSchema>;

export const importChangeSchema = z.object({ field: z.string(), from: z.unknown(), to: z.unknown() });
export const importItemSchema = z.object({
    key: z.string(),
    label: z.string(),
    action: z.enum(['create', 'update', 'skip']),
    changes: z.array(importChangeSchema),
    /** Why it is skipped, or what was withheld; null when nothing needs saying. */
    reason: z.string().nullable(),
    /** Field paths whose value was withheld because it looked secret. */
    redacted: z.array(z.string()),
});
export const importSectionSchema = z.object({
    name: configurationSectionNameSchema,
    label: z.string(),
    importable: z.boolean(),
    note: z.string().nullable(),
    counts: z.object({ create: z.number().int(), update: z.number().int(), skip: z.number().int() }),
    items: z.array(importItemSchema),
});
export const importPlanSchema = z.object({
    schemaVersion: z.number().int().positive(),
    sections: z.array(importSectionSchema),
    totals: z.object({ create: z.number().int(), update: z.number().int(), skip: z.number().int() }),
    redaction: z.object({ redacted: z.array(z.string()), note: z.string() }),
});
export type ImportPlan = z.infer<typeof importPlanSchema>;

export const platformExportContract = oc.tag('Configuration export').prefix('/platform-export').router({
    document: oc
        .route({ method: 'GET', path: '/document', summary: 'Download the full configuration, secrets redacted' })
        .input(z.object({}))
        .output(z.object({ document: configurationDocumentSchema })),
    preview: oc
        .route({ method: 'POST', path: '/preview', summary: 'What an import would create, update or skip' })
        .input(z.object({ document: configurationDocumentSchema }))
        .output(z.object({ plan: importPlanSchema })),
    apply: oc
        .route({ method: 'POST', path: '/apply', summary: 'Apply an import after previewing it (administrators)' })
        .input(z.object({ document: configurationDocumentSchema, confirm: z.literal(true) }))
        .output(
            z.object({
                plan: importPlanSchema,
                applied: z.object({ created: z.number().int(), updated: z.number().int(), skipped: z.number().int() }),
            }),
        ),
});
