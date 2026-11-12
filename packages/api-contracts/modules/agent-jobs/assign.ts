import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentRoleSchema } from './schemas';

const kindSchema = z.enum(['issue', 'pull_request']);

/** What a repository's policy lets a person hand to the bot: the choices the "Assign work" dialog may offer. */
export const assignRepositorySchema = z.object({
    /** Platform the scope belongs to. */
    platform: z.string(),
    platformName: z.string(),
    /** The work scope: a repository or a project. */
    repositoryFullName: z.string(),
    /** Where the work will be applied (null when no code repository is bound: the scope cannot be assigned yet). */
    codeTarget: z.object({ plugin: z.string(), repository: z.string() }).nullable(),
    kinds: z.array(kindSchema),
    /** Roles allowed per kind. */
    roles: z.object({ issue: z.array(agentRoleSchema), pull_request: z.array(agentRoleSchema) }),
    provider: z.string(),
    model: z.string().nullable(),
});

export const assignItemSchema = z.object({
    number: z.number(),
    /** How people write this item on its platform: `PROJ-12`, `owner/name#7`. */
    ref: z.string(),
    title: z.string(),
    url: z.string(),
    author: z.string().nullable(),
    updatedAt: z.string(),
    kind: kindSchema,
    labels: z.array(z.string()),
    eligible: z.boolean(),
    /** Why the policy refuses this item (null when eligible). */
    reason: z.string().nullable(),
    roles: z.array(agentRoleSchema),
    /** Projects whose policy applied to this item. */
    projects: z.array(z.string()),
});

export const assignOptionsContract = oc
    .route({ method: 'GET', path: '/assign/repositories', summary: 'Repositories the policies let you hand work to the bot in' })
    .input(z.object({}))
    .output(z.object({ repositories: z.array(assignRepositorySchema) }));

export const assignItemsContract = oc
    .route({ method: 'GET', path: '/assign/items', summary: 'Open issues or pull requests, each marked with what the policy allows' })
    .input(z.object({ platform: z.string().max(64).optional(), repositoryFullName: z.string().max(200), kind: kindSchema }))
    .output(z.object({ items: z.array(assignItemSchema) }));
