import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * One place for platform-wide behaviour that used to need editing `.env`. Every setting is described by a definition (label,
 * help, type, options) and has an effective value with its provenance: a project value, a global one, the environment, or the
 * built-in default. Reads are open to any member; changes are administrators only. Routes: /settings/*
 */
export const settingValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export const settingSourceSchema = z.enum(['project', 'global', 'env', 'default']);

export const settingOptionSchema = z.object({ value: z.string(), label: z.string(), hint: z.string().optional() });

export const settingViewSchema = z.object({
    key: z.string(),
    group: z.string(),
    label: z.string(),
    help: z.string(),
    type: z.enum(['select', 'multiselect', 'toggle', 'number', 'list', 'text', 'url']),
    /** The value that applies in the asked scope, and where it comes from. */
    value: settingValueSchema,
    source: settingSourceSchema,
    /** What the setting falls back to when its value here is reset (shown greyed when a project inherits). */
    inherited: z.object({ value: settingValueSchema, source: settingSourceSchema }),
    default: settingValueSchema,
    /** The environment variable that provides the deployment default, and whether it is set. */
    env: z.string().nullable(),
    envSet: z.boolean(),
    /** Where it may be set: `global` always, `project` where a project may override it. */
    scopes: z.array(z.enum(['global', 'project'])),
    requires: z.object({ key: z.string(), label: z.string(), hint: z.string(), met: z.boolean() }).nullable(),
    options: z.array(settingOptionSchema).nullable(),
    /** Why the options could not be listed; the control then degrades to what is known. */
    optionsError: z.string().nullable(),
    number: z.object({ min: z.number(), max: z.number(), step: z.number(), unit: z.string().nullable() }).nullable(),
    list: z.object({ itemHint: z.string().nullable(), maxItems: z.number(), suggestions: z.array(z.string()) }).nullable(),
    allowEmpty: z.boolean(),
    updatedBy: z.string().nullable(),
    updatedAt: z.string().nullable(),
});

export const settingAuditSchema = z.object({
    id: z.string(),
    key: z.string(),
    label: z.string(),
    scope: z.string(),
    old: settingValueSchema.nullable(),
    new: settingValueSchema.nullable(),
    actor: z.string(),
    at: z.string(),
});

const scopeInput = z.string().min(1).max(260).optional();

export const settingsContract = oc.tag('Settings').prefix('/settings').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Every setting with its effective value, provenance and options' })
        .input(z.object({ /** `global` (default) or `<platform>:<project>`. */ scope: scopeInput }))
        .output(
            z.object({
                scope: z.string(),
                groups: z.array(z.object({ name: z.string(), settings: z.array(settingViewSchema) })),
                /** Projects a setting can be overridden for. */
                projects: z.array(settingOptionSchema),
                projectsError: z.string().nullable(),
            }),
        ),
    set: oc
        .route({ method: 'POST', path: '/set', summary: 'Set a setting (administrators)' })
        .input(z.object({ key: z.string().min(1).max(80), scope: scopeInput, value: settingValueSchema }))
        .output(z.object({ setting: settingViewSchema })),
    reset: oc
        .route({ method: 'POST', path: '/reset', summary: 'Go back to the inherited value (administrators)' })
        .input(z.object({ key: z.string().min(1).max(80), scope: scopeInput }))
        .output(z.object({ setting: settingViewSchema })),
    audit: oc
        .route({ method: 'GET', path: '/audit', summary: 'Recent changes' })
        .input(z.object({ limit: z.coerce.number().int().min(1).max(200).default(30) }))
        .output(z.object({ entries: z.array(settingAuditSchema) })),
});
