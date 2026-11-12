import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * What a project's agent may touch: repositories with read or write access (besides the project's own code
 * repository), and the access the agent asked for during a job, decided by an administrator.
 * Routes: /projects/*
 */
export const accessModeSchema = z.enum(['read', 'write']);

export const scopeRepositorySchema = z.object({
    id: z.string(),
    sourcePlugin: z.string(),
    sourceScope: z.string(),
    codePlugin: z.string(),
    repository: z.string(),
    access: accessModeSchema,
    purpose: z.string(),
    baseBranch: z.string().nullable(),
    updatedBy: z.string().nullable(),
    updatedAt: z.string(),
});

export const repoAccessRequestSchema = z.object({
    id: z.string(),
    jobId: z.string(),
    sourcePlugin: z.string(),
    sourceScope: z.string(),
    codePlugin: z.string(),
    repository: z.string(),
    access: accessModeSchema,
    reason: z.string(),
    status: z.enum(['pending', 'approved', 'denied']),
    remember: z.boolean(),
    decidedBy: z.string().nullable(),
    decidedAt: z.string().nullable(),
    createdAt: z.string(),
});

export const projectsContract = oc.tag('Projects').prefix('/projects').router({
    listRepositories: oc
        .route({ method: 'GET', path: '/repositories', summary: 'Repositories projects may use (all, or one project)' })
        .input(z.object({ sourcePlugin: z.string().max(64).optional(), sourceScope: z.string().max(200).optional() }))
        .output(z.object({ repositories: z.array(scopeRepositorySchema) })),
    saveRepository: oc
        .route({ method: 'POST', path: '/repositories/save', summary: 'Give a project read or write access to a repository' })
        .input(
            z.object({
                sourcePlugin: z.string().max(64),
                sourceScope: z.string().max(200),
                codePlugin: z.string().max(64),
                repository: z.string().trim().max(200),
                access: accessModeSchema,
                purpose: z.string().max(1000).optional(),
                baseBranch: z.string().max(255).nullable().optional(),
            }),
        )
        .output(z.object({ repository: scopeRepositorySchema })),
    removeRepository: oc
        .route({ method: 'POST', path: '/repositories/remove', summary: 'Remove a repository from a project' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    listAccessRequests: oc
        .route({ method: 'GET', path: '/access-requests', summary: 'Repository access the agent asked for' })
        .input(z.object({ status: z.enum(['pending', 'decided', 'all']).default('pending') }))
        .output(z.object({ requests: z.array(repoAccessRequestSchema) })),
    jobAccessRequests: oc
        .route({ method: 'GET', path: '/access-requests/job', summary: 'Access requests of one job' })
        .input(z.object({ jobId: z.string() }))
        .output(z.object({ requests: z.array(repoAccessRequestSchema) })),
    decideAccessRequest: oc
        .route({ method: 'POST', path: '/access-requests/decide', summary: 'Approve (for the job, or for the whole project) or deny an access request' })
        .input(z.object({ id: z.string(), approve: z.boolean(), remember: z.boolean().default(false) }))
        .output(z.object({ request: repoAccessRequestSchema })),
});

export type ProjectsContract = typeof projectsContract;
