import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Playbooks: reusable, parameterised task templates ("Security review of a pull request", "Weekly summary"). Anyone who may
 * start work can run one; administrators write their own. Routes: /playbooks/*
 */
export const playbookModeSchema = z.enum(['review', 'test', 'investigate']);
export const playbookVariableTypeSchema = z.enum(['text', 'multiline', 'repository', 'pull_request', 'environment', 'select', 'number']);

export const playbookVariableSchema = z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower-case letters, digits and underscores, starting with a letter'),
    label: z.string().trim().min(1).max(80),
    type: playbookVariableTypeSchema,
    required: z.boolean().default(false),
    default: z.string().max(2000).nullable().default(null),
    options: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
    help: z.string().max(300).default(''),
});
export type PlaybookVariable = z.infer<typeof playbookVariableSchema>;

const scopeSchema = z.string().trim().min(1).max(300).regex(/^(global|[a-z0-9_-]+:.+)$/i, 'global, or <platform>:<project>');

export const playbookSchema = z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    category: z.string(),
    icon: z.string().nullable(),
    mode: playbookModeSchema,
    instruction: z.string(),
    variables: z.array(playbookVariableSchema),
    targetVariable: z.string().nullable(),
    environmentVariable: z.string().nullable(),
    scope: z.string(),
    builtin: z.boolean(),
    enabled: z.boolean(),
    createdBy: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
});
export type PlaybookView = z.infer<typeof playbookSchema>;

export const playbookInputSchema = z.object({
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,59}$/, 'lower-case letters, digits and dashes').optional(),
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(300).default(''),
    category: z.string().trim().min(1).max(50).default('General'),
    icon: z.string().trim().max(40).nullable().default(null),
    mode: playbookModeSchema,
    instruction: z.string().min(1).max(6000),
    variables: z.array(playbookVariableSchema).max(20).default([]),
    targetVariable: z.string().nullable().default(null),
    environmentVariable: z.string().nullable().default(null),
    scope: scopeSchema.default('global'),
    enabled: z.boolean().default(true),
});
export type PlaybookInput = z.infer<typeof playbookInputSchema>;

const values = z.record(z.string(), z.string().max(4000));

export const playbooksContract = oc.tag('Playbooks').prefix('/playbooks').router({
    list: oc
        .route({ method: 'GET', path: '/', summary: 'Playbooks, optionally one category' })
        .input(z.object({ category: z.string().max(50).optional(), scope: z.string().max(300).optional() }))
        .output(z.object({ playbooks: z.array(playbookSchema) })),
    get: oc
        .route({ method: 'GET', path: '/get', summary: 'One playbook' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ playbook: playbookSchema })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Write a playbook (administrators)' })
        .input(playbookInputSchema)
        .output(z.object({ playbook: playbookSchema })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Edit a custom playbook (administrators)' })
        .input(z.object({ id: z.string(), patch: playbookInputSchema.partial() }))
        .output(z.object({ playbook: playbookSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Delete a custom playbook (administrators)' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ ok: z.boolean() })),
    duplicate: oc
        .route({ method: 'POST', path: '/duplicate', summary: 'Copy a playbook (a built-in one too) into an editable custom playbook (administrators)' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ playbook: playbookSchema })),
    preview: oc
        .route({ method: 'POST', path: '/preview', summary: 'What the agent would be told with these values' })
        .input(z.object({ id: z.string(), variables: values.default({}) }))
        .output(z.object({ instruction: z.string(), missing: z.array(z.string()) })),
    run: oc
        .route({ method: 'POST', path: '/run', summary: 'Run a playbook' })
        .input(z.object({ id: z.string(), variables: values.default({}) }))
        .output(z.object({ jobId: z.string(), created: z.boolean() })),
});
