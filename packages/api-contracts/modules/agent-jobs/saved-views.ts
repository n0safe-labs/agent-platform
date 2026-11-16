import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Named job filters, shared with the team. A view is owned by whoever saved it; `shared` makes it visible to every member,
 * otherwise only its owner sees it. The filters are the same ones the jobs table sends to `list`, so applying a view is a
 * plain list request away.
 */
export const jobSavedViewSchema = z.object({
    id: z.string(),
    name: z.string(),
    /** Login of the creator, or `setup`/`token:<login>`. */
    owner: z.string(),
    shared: z.boolean(),
    state: z.string(),
    repository: z.string(),
    query: z.string(),
    role: z.string(),
    sort: z.enum(['createdAt', 'updatedAt']),
    createdAt: z.string(),
    updatedAt: z.string(),
});

const viewFilters = {
    state: z.string().max(40).optional(),
    repository: z.string().max(200).optional(),
    query: z.string().trim().max(120).optional(),
    role: z.string().max(40).optional(),
    sort: z.enum(['createdAt', 'updatedAt']).optional(),
};

export const jobSavedViewsListContract = oc
    .route({ method: 'GET', path: '/views/list', summary: 'Saved job views visible to the caller (own and shared)' })
    .input(z.object({}))
    .output(z.object({ views: z.array(jobSavedViewSchema) }));

export const jobSavedViewCreateContract = oc
    .route({ method: 'POST', path: '/views/create', summary: 'Save a named set of job filters' })
    .input(z.object({ name: z.string().trim().min(1).max(60), shared: z.boolean().optional(), ...viewFilters }))
    .output(z.object({ view: jobSavedViewSchema }));

export const jobSavedViewUpdateContract = oc
    .route({ method: 'POST', path: '/views/update', summary: 'Rename, share or change a saved view (owner or administrator)' })
    .input(z.object({ id: z.string().min(1).max(80), name: z.string().trim().min(1).max(60).optional(), shared: z.boolean().optional(), ...viewFilters }))
    .output(z.object({ view: jobSavedViewSchema }));

export const jobSavedViewRemoveContract = oc
    .route({ method: 'POST', path: '/views/remove', summary: 'Delete a saved view (owner or administrator)' })
    .input(z.object({ id: z.string().min(1).max(80) }))
    .output(z.object({ removed: z.boolean() }));
