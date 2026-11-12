import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Which code a work scope is applied against: "Jira project PROJ is solved in acme/app on GitHub". A scope on a platform
 * that also hosts code needs no binding (a GitHub repository is its own code repository).
 * Routes: /bindings/*
 */
export const bindingSchema = z.object({
    id: z.string(),
    sourcePlugin: z.string(),
    sourceScope: z.string(),
    codePlugin: z.string(),
    codeRepository: z.string(),
    baseBranch: z.string().nullable(),
    enabled: z.boolean(),
    updatedAt: z.string(),
});

export const bindingsContract = oc.tag('Bindings').prefix('/bindings').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Work scopes chained to a code repository' })
        .input(z.object({}))
        .output(z.object({ bindings: z.array(bindingSchema) })),
    save: oc
        .route({ method: 'POST', path: '/save', summary: 'Chain a work scope to a code repository (the repository must be reachable)' })
        .input(
            z.object({
                sourcePlugin: z.string().max(64),
                sourceScope: z.string().max(200),
                codePlugin: z.string().max(64),
                codeRepository: z.string().max(200),
                baseBranch: z.string().max(255).nullable().optional(),
                enabled: z.boolean().default(true),
            }),
        )
        .output(z.object({ binding: bindingSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Remove a binding' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
});

export type BindingsContract = typeof bindingsContract;
