import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Runbooks: stored, executable instructions with required variables. A run renders the template and starts one
 * supervised job through the normal review path, so policy and routing still apply. A run must be confirmed first.
 * Routes: /runbooks/*
 */
export const runbookVariableSchema = z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower-case letters, digits and underscores, starting with a letter'),
    label: z.string().trim().min(1).max(80),
    type: z.enum(['text', 'multiline', 'number', 'select', 'repository', 'pull_request']).default('text'),
    required: z.boolean().default(false),
    default: z.string().max(2000).nullable().default(null),
    options: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
    help: z.string().max(300).default(''),
});
export type RunbookVariable = z.infer<typeof runbookVariableSchema>;

export const runbookInputSchema = z.object({
    key: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,59}$/, 'lower-case letters, numbers and dashes'),
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(300).default(''),
    scope: z.string().trim().min(1).max(300),
    mode: z.enum(['review', 'test', 'investigate']).default('investigate'),
    instruction: z.string().min(1).max(6000),
    variables: z.array(runbookVariableSchema).max(20).default([]),
    /** Shown in the confirmation before a run starts. */
    confirmText: z.string().trim().max(300).default(''),
});
export type RunbookInput = z.infer<typeof runbookInputSchema>;

export const runbookSchema = runbookInputSchema.extend({
    version: z.number().int().positive(),
    updatedAt: z.string(),
    updatedBy: z.string().nullable(),
});
export type RunbookView = z.infer<typeof runbookSchema>;

const where = z.object({ key: runbookInputSchema.shape.key, scope: runbookInputSchema.shape.scope });

export const runbooksContract = oc.tag('Runbooks').prefix('/runbooks').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Executable runbooks, optionally one scope' })
        .input(z.object({ scope: z.string().trim().max(300).optional() }))
        .output(z.object({ runbooks: z.array(runbookSchema), problems: z.array(z.string()) })),
    get: oc
        .route({ method: 'GET', path: '/get', summary: 'One runbook' })
        .input(where)
        .output(z.object({ runbook: runbookSchema })),
    save: oc
        .route({ method: 'POST', path: '/save', summary: 'Store a new version of a runbook (administrators)' })
        .input(runbookInputSchema)
        .output(z.object({ runbook: runbookSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Remove every version of a runbook (administrators)' })
        .input(where)
        .output(z.object({ removed: z.number().int().nonnegative() })),
    run: oc
        .route({ method: 'POST', path: '/run', summary: 'Confirm and start a runbook as one supervised job' })
        .input(where.extend({ variables: z.record(z.string(), z.string().max(4000)).default({}), confirmed: z.boolean() }))
        .output(z.object({ jobId: z.string(), created: z.boolean(), rendered: z.string() })),
});

export type RunbooksContract = typeof runbooksContract;
