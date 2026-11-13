import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Where software runs: the environments people registered and agents found, what agents asked for, and what test runs found.
 * Routes: /environments/*
 */
/** Any label (`staging`, `qa-eu`, `customer-demo`...). The five below are only suggestions; what an environment may DO is `protected` and `allowWrites`. */
export const environmentKindSchema = z.string().trim().min(1).max(40);
export const SUGGESTED_ENVIRONMENT_KINDS = ['production', 'staging', 'preview', 'local', 'other'] as const;

/** One place to reach an environment: its website, its API, an admin console, its docs... */
export const environmentEndpointSchema = z.object({
    name: z.string().trim().min(1).max(40),
    url: z.string().trim().min(1).max(500),
    /** What it is, so an agent picks the right one (`web`, `api`, `admin`, `docs`, `health`, anything). */
    type: z.string().trim().min(1).max(30).default('web'),
    notes: z.string().trim().max(300).default(''),
});

/**
 * Anything attached to an environment that an agent should know when it works there: a note written here, a knowledge source
 * or page, a memory. Attached knowledge is searched first when an agent tests or reviews against this environment.
 */
export const environmentLinkSchema = z.object({
    id: z.string(),
    environmentId: z.string(),
    targetKind: z.enum(['note', 'knowledge_source', 'knowledge_doc', 'memory']),
    /** The source, page or memory id; null for a note. */
    targetId: z.string().nullable(),
    title: z.string(),
    body: z.string(),
    createdAt: z.string(),
});
export const environmentStatusSchema = z.enum(['proposed', 'confirmed', 'retired']);

export const environmentSchema = z.object({
    id: z.string(),
    /** `global` (the organisation), `<platform>:<project>` or `repo:<platform>:<owner/name>`. */
    scope: z.string(),
    name: z.string(),
    kind: environmentKindSchema,
    baseUrl: z.string(),
    apiUrl: z.string().nullable(),
    /** More places to reach it, beyond the two above. */
    endpoints: z.array(environmentEndpointSchema),
    notes: z.string(),
    /** Free key/values an agent can read: `region`, `owner`, `login hint`, `data reset`: anything worth knowing. */
    facts: z.record(z.string(), z.string()),
    /** Other projects or repositories (`<platform>:<project>` or `repo:<platform>:<owner/name>`) this environment also serves. */
    appliesTo: z.array(z.string()),
    /** Never written to by a test run, whatever else is set. Production is protected by default. */
    protected: z.boolean(),
    allowWrites: z.boolean(),
    links: z.array(environmentLinkSchema),
    status: environmentStatusSchema,
    /** `agent` or `user:<name>`. */
    source: z.string(),
    sourceJobId: z.string().nullable(),
    lastVerifiedAt: z.string().nullable(),
    lastResult: z.enum(['pass', 'fail', 'unknown']),
    updatedAt: z.string(),
});

export const environmentRequestSchema = z.object({
    id: z.string(),
    scope: z.string(),
    jobId: z.string().nullable(),
    need: z.string(),
    reason: z.string(),
    status: z.enum(['open', 'resolved', 'declined']),
    resolvedBy: z.string().nullable(),
    createdAt: z.string(),
});

export const testCheckSchema = z.object({ name: z.string(), status: z.enum(['pass', 'fail', 'skipped']), detail: z.string(), evidence: z.string().optional() });

export const testRunSchema = z.object({
    id: z.string(),
    jobId: z.string(),
    scope: z.string(),
    environmentName: z.string(),
    summary: z.string(),
    checks: z.array(testCheckSchema),
    passed: z.number(),
    failed: z.number(),
    skipped: z.number(),
    createdAt: z.string(),
});

const environmentInput = z.object({
    scope: z.string().trim().min(1).max(200).default('global'),
    name: z.string().trim().min(1).max(40),
    kind: environmentKindSchema.default('staging'),
    baseUrl: z.string().trim().min(1).max(500),
    apiUrl: z.string().trim().max(500).optional(),
    endpoints: z.array(environmentEndpointSchema).max(20).default([]),
    notes: z.string().trim().max(1500).default(''),
    facts: z.record(z.string().trim().min(1).max(40), z.string().trim().max(300)).default({}),
    appliesTo: z.array(z.string().trim().max(200)).max(50).default([]),
    protected: z.boolean().optional(),
    allowWrites: z.boolean().default(false),
});

export const environmentsContract = oc.tag('Environments').prefix('/environments').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Every environment, the requests for new ones, and recent test runs' })
        .input(z.object({}))
        .output(z.object({ environments: z.array(environmentSchema), requests: z.array(environmentRequestSchema), runs: z.array(testRunSchema) })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Register an environment' })
        .input(environmentInput)
        .output(z.object({ environment: environmentSchema })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Edit, confirm or retire an environment' })
        .input(environmentInput.omit({ scope: true, name: true }).partial().extend({ id: z.string(), status: environmentStatusSchema.optional() }))
        .output(z.object({ environment: environmentSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Delete an environment' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    addLink: oc
        .route({ method: 'POST', path: '/links/add', summary: 'Attach a note, a knowledge source or page, or a memory to an environment' })
        .input(z.object({ environmentId: z.string(), targetKind: z.enum(['note', 'knowledge_source', 'knowledge_doc', 'memory']), targetId: z.string().optional(), title: z.string().trim().max(120).optional(), body: z.string().trim().max(4000).optional() }))
        .output(z.object({ link: environmentLinkSchema })),
    removeLink: oc
        .route({ method: 'POST', path: '/links/remove', summary: 'Detach something from an environment' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    resolveRequest: oc
        .route({ method: 'POST', path: '/requests/resolve', summary: 'Answer an agent’s request for an environment' })
        .input(z.object({ id: z.string(), status: z.enum(['resolved', 'declined']), environmentId: z.string().optional() }))
        .output(z.object({ resolved: z.boolean() })),
});
