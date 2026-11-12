import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Settings for part of the work: one project, board, epic, sprint, component or code repository, as the platform the work
 * comes from has them (Jira has boards and epics, GitHub has organizations and Projects boards, GitLab has groups). They are
 * layered over the repository's own configuration when a job runs; the most specific dimension wins, and the instructions of
 * every matching scope are kept.
 * Routes: /scopes/*
 */
export const scopeDimensionSchema = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/, 'A dimension id, like project, board or epic');

export const scopeOverridesSchema = z.object({
    autonomy: z.enum(['interactive', 'autonomous']).optional(),
    instructions: z.string().max(20000).optional(),
    harness: z.string().max(64).nullable().optional(),
    allowAccessRequests: z.boolean().optional(),
    publishDraftPr: z.boolean().optional(),
    createIssues: z.boolean().optional(),
    createSubAgents: z.boolean().optional(),
    maxSubAgents: z.number().int().min(0).max(50).optional(),
    maxSteps: z.number().int().min(5).max(500).optional(),
    toolPreset: z.enum(['full', 'no-shell', 'read-only']).optional(),
    effort: z.enum(['auto', 'quick', 'standard', 'thorough']).optional(),
    allowedPaths: z.array(z.string().trim().max(300)).max(100).optional(),
    blockedPaths: z.array(z.string().trim().max(300)).max(100).optional(),
});

export const scopedSettingSchema = z.object({
    id: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    position: z.number(),
    /** Which of the platform's dimensions this applies to: project, board, epic, sprint, component, repository… */
    dimension: scopeDimensionSchema,
    /** The platform whose dimension it is (for a repository, the code platform); null = any. */
    sourcePlugin: z.string().nullable(),
    /** A name pattern over the values the work has for that dimension. */
    pattern: z.string(),
    overrides: scopeOverridesSchema,
    updatedAt: z.string(),
});

export const dimensionSchema = z.object({ id: z.string(), label: z.string(), hint: z.string(), example: z.string(), rank: z.number() });

const scopeInput = z.object({
    name: z.string().trim().max(120).optional(),
    enabled: z.boolean().default(true),
    position: z.number().int().min(0).max(10000).optional(),
    dimension: scopeDimensionSchema,
    sourcePlugin: z.string().max(64).nullable().optional(),
    pattern: z.string().trim().min(1).max(200),
    overrides: scopeOverridesSchema,
});

export const scopesContract = oc.tag('Scopes').prefix('/scopes').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Scoped settings (project, repository, board, epic)' })
        .input(z.object({}))
        .output(z.object({ scopes: z.array(scopedSettingSchema) })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Add settings for a project, repository, board or epic' })
        .input(scopeInput)
        .output(z.object({ scope: scopedSettingSchema })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Change scoped settings' })
        .input(scopeInput.extend({ id: z.string() }))
        .output(z.object({ scope: scopedSettingSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Remove scoped settings' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    dimensions: oc
        .route({ method: 'GET', path: '/dimensions', summary: 'What settings can be scoped to: each enabled platform\'s own dimensions, and the code repository' })
        .input(z.object({}))
        .output(
            z.object({
                platforms: z.array(z.object({ id: z.string(), name: z.string(), dimensions: z.array(dimensionSchema) })),
                code: dimensionSchema,
            }),
        ),
    values: oc
        .route({ method: 'GET', path: '/values', summary: 'Values a platform knows for a dimension, for pickers (empty means: type it)' })
        .input(z.object({ platform: z.string().max(64), dimension: scopeDimensionSchema, scope: z.string().max(200).optional(), query: z.string().max(100).optional() }))
        .output(z.object({ values: z.array(z.object({ value: z.string(), label: z.string().optional() })) })),
    preview: oc
        .route({ method: 'POST', path: '/preview', summary: 'What settings would apply to a piece of work (for testing the rules)' })
        .input(
            z.object({
                sourcePlugin: z.string().max(64),
                codePlugin: z.string().max(64).optional(),
                project: z.string().max(200),
                repository: z.string().max(200),
                /** For each dimension, the values the item has: `{ epic: ['PORTAL-12'], board: ['Portal board'] }`. */
                context: z.record(scopeDimensionSchema, z.array(z.string().max(200)).max(20)).optional(),
            }),
        )
        .output(z.object({ overrides: scopeOverridesSchema, applied: z.array(z.object({ id: z.string(), name: z.string(), dimension: scopeDimensionSchema })) })),
});

export type ScopesContract = typeof scopesContract;
