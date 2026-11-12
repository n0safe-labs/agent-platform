import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Links between platforms: work from a source may use a target for some capabilities. The rules decide what an agent may
 * reach on another platform without asking, and what the dashboard offers in its pickers.
 * Routes: /links/*
 */
export const linkCapabilitySchema = z.enum(['code-read', 'code-write', 'sub-issues', 'notify', 'pick']);

export const platformLinkSchema = z.object({
    id: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    position: z.number(),
    /** Platform the work comes from; null = any. */
    sourcePlugin: z.string().nullable(),
    /** Glob over the source scope (`acme/*`, `PROJ`); null = any. */
    sourcePattern: z.string().nullable(),
    targetPlugin: z.string(),
    /** Glob over the target's repositories or projects. */
    targetPattern: z.string(),
    capabilities: z.array(linkCapabilitySchema),
    roles: z.array(z.string()),
    kinds: z.array(z.string()),
    labels: z.array(z.string()),
    updatedAt: z.string(),
});

const linkInput = z.object({
    name: z.string().trim().max(120).optional(),
    enabled: z.boolean().default(true),
    sourcePlugin: z.string().max(64).nullable().optional(),
    sourcePattern: z.string().trim().max(200).nullable().optional(),
    targetPlugin: z.string().max(64),
    targetPattern: z.string().trim().max(200).optional(),
    capabilities: z.array(linkCapabilitySchema).min(1),
    roles: z.array(z.string().max(40)).max(10).optional(),
    kinds: z.array(z.enum(['issue', 'pull_request'])).max(2).optional(),
    labels: z.array(z.string().max(100)).max(30).optional(),
});

export const reachableTargetSchema = z.object({
    platform: z.string(),
    platformName: z.string(),
    scope: z.string(),
    kind: z.enum(['repository', 'project']),
    capabilities: z.array(linkCapabilitySchema),
    via: z.array(z.string()),
});

export const linksContract = oc.tag('Links').prefix('/links').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Links between platforms' })
        .input(z.object({}))
        .output(z.object({ links: z.array(platformLinkSchema) })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Link a source of work to a target on another platform' })
        .input(linkInput)
        .output(z.object({ link: platformLinkSchema })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Change a link' })
        .input(linkInput.extend({ id: z.string() }))
        .output(z.object({ link: platformLinkSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Remove a link' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    reachable: oc
        .route({ method: 'GET', path: '/reachable', summary: 'Everything a project may reach through links (for pickers), optionally for one capability' })
        .input(
            z.object({
                sourcePlugin: z.string().max(64),
                sourceScope: z.string().max(200),
                capability: linkCapabilitySchema.optional(),
                role: z.string().max(40).optional(),
                kind: z.enum(['issue', 'pull_request']).optional(),
            }),
        )
        .output(z.object({ targets: z.array(reachableTargetSchema) })),
});

export type LinksContract = typeof linksContract;
