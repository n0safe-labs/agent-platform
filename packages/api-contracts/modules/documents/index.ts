import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Versioned JSON definitions owned by the dashboard: harness specs, workflows, skills, prompt versions, evaluation
 * suites and templates. Every put creates a new immutable version; the current one is the highest version.
 * Routes: /documents/*
 */
export const documentKindSchema = z.string().trim().min(2).max(40).regex(/^[a-z][a-z0-9_-]*$/, 'Use lowercase letters, numbers, "-" or "_"');
export const documentScopeSchema = z.string().trim().min(1).max(200);
export const documentKeySchema = z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'Use letters, numbers, ".", "-" or "_"');

export const documentSchema = z.object({
    id: z.string(),
    kind: z.string(),
    scope: z.string(),
    key: z.string(),
    version: z.number(),
    data: z.record(z.string(), z.unknown()),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
});
export type DocumentView = z.infer<typeof documentSchema>;

const documentWhere = z.object({ kind: documentKindSchema, scope: documentScopeSchema.default('global'), key: documentKeySchema });

export const documentsContract = oc.tag('Documents').prefix('/documents').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Current version of every document, optionally by kind and scope' })
        .input(z.object({ kind: documentKindSchema.optional(), scope: documentScopeSchema.optional() }))
        .output(z.object({ documents: z.array(documentSchema) })),
    get: oc
        .route({ method: 'GET', path: '/get', summary: 'One document by its address, optionally a specific version' })
        .input(documentWhere.extend({ version: z.coerce.number().int().min(1).optional() }))
        .output(z.object({ document: documentSchema })),
    versions: oc
        .route({ method: 'GET', path: '/versions', summary: 'Every immutable version of one document, newest first' })
        .input(documentWhere)
        .output(z.object({ documents: z.array(documentSchema) })),
    put: oc
        .route({ method: 'POST', path: '/put', summary: 'Store a new version of a document' })
        .input(documentWhere.extend({ data: z.record(z.string(), z.unknown()) }))
        .output(z.object({ document: documentSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Remove every version of one document' })
        .input(documentWhere)
        .output(z.object({ removed: z.number() })),
});
