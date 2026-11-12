import { oc } from '@orpc/contract';
import { z } from 'zod';
import { configFieldSchema } from '../plugins';

/**
 * Platforms (plugins: GitHub, Jira...) as the dashboard sees them. Nothing here is GitHub-specific: any platform
 * answers the same calls. Every call takes an optional `platform` (a plugin id); without it the only enabled platform with the right capability answers.
 * A platform can be a source of work, a place code lives, or both.
 * Routes: /code-host/*
 */
const platformInput = z.object({ platform: z.string().max(64).optional() });
export const platformCapabilitySchema = z.enum(['work-source', 'code-host']);
export const botSchema = z.object({
    name: z.string(),
    slug: z.string(),
    /** What people type to tag it, e.g. "@atlas". */
    handle: z.string(),
    mentionHandles: z.array(z.string()),
    /** Applying this label hands an issue/PR to the bot. */
    triggerLabel: z.string(),
    /** Applying this label asks the bot to triage only. */
    triageLabel: z.string(),
    botLogin: z.string(),
    avatarUrl: z.string(),
    ownerLogin: z.string().nullable(),
    /** Assigning issues/PRs to this account hands the work to the bot. */
    assignee: z.object({ login: z.string(), id: z.union([z.number(), z.string()]) }).nullable(),
    /** `app` = the host's native bot account; `account` = a connected real account speaking as the bot. */
    speaksAs: z.enum(['app', 'account']),
    speakerLogin: z.string(),
});

export const personSchema = z.object({ id: z.union([z.number(), z.string()]), login: z.string(), avatarUrl: z.string().nullable() });

export const workItemSchema = z.object({
    number: z.number(),
    title: z.string(),
    url: z.string(),
    author: z.string().nullable(),
    updatedAt: z.string(),
    kind: z.enum(['issue', 'pull_request']),
    labels: z.array(z.string()),
});

export const projectSchema = z.object({ id: z.string(), title: z.string(), url: z.string(), owner: z.string() });

const linkSchema = z.object({ label: z.string(), url: z.string() });

export const workScopeSchema = z.object({
    id: z.string(),
    label: z.string(),
    kind: z.enum(['repository', 'project']),
    private: z.boolean().optional(),
    url: z.string().nullable().optional(),
    defaultBranch: z.string().nullable().optional(),
});

export const platformSummarySchema = z.object({
    id: z.string(),
    name: z.string(),
    provides: z.array(platformCapabilitySchema),
    /** Whether it is turned on. Platforms start off and are enabled when needed. */
    enabled: z.boolean(),
    /** Whether people can sign in to the dashboard with it (once its bot is connected and sign-in is set up). */
    canSignIn: z.boolean(),
    configured: z.boolean(),
    bot: z.object({ name: z.string(), handle: z.string(), avatarUrl: z.string() }).nullable(),
    warnings: z.array(z.string()),
});

export const hostStatusSchema = z.object({
    /** Which plugin this status is about. */
    plugin: z.object({ id: z.string(), name: z.string() }),
    /** What the platform can be used for. */
    provides: z.array(platformCapabilitySchema),
    configured: z.boolean(),
    bot: botSchema.nullable(),
    installUrl: z.string().nullable(),
    installed: z.boolean(),
    appUrl: z.string().nullable(),
    setupUrl: z.string().nullable().optional(),
    installations: z.array(
        z.object({
            id: z.number(),
            accountLogin: z.string(),
            accountType: z.string().nullable(),
            repositorySelection: z.string().nullable(),
            suspended: z.boolean(),
        }),
    ),
    repositories: z.array(
        z.object({
            fullName: z.string(),
            private: z.boolean(),
            defaultBranch: z.string().nullable(),
            installationId: z.number(),
        }),
    ),
    /** Whether a real account can be connected to speak as the bot. */
    canConnectAccount: z.boolean(),
    /** Whether the platform can register a new bot itself (GitHub), or only use an account that already exists (Jira). */
    canCreateBot: z.boolean(),
    /** Whether a real account can be linked as the "machine user" whose assignment hands work to the bot (GitHub). */
    canLinkAssignee: z.boolean(),
    /** Places work can come from on this platform (repositories, projects). Empty for a code-only platform. */
    scopes: z.array(workScopeSchema),
    /** Things to fix before the bot can work (e.g. the host cannot reach this server). */
    warnings: z.array(z.string()),
    /** What to say about registering the webhook, in the platform's own words (null when it has nothing to add). */
    webhookHint: z.string().nullable(),
    /**
     * The address to register on the platform so it announces new work. Null when the platform cannot reach this
     * server, because a webhook pointing at localhost is never delivered.
     */
    webhookUrl: z.string().nullable(),
    /** Present when an existing bot can be connected instead of creating one: the form to render and what to set up first. */
    connect: z
        .object({
            fields: z.array(configFieldSchema),
            instructions: z.array(z.string()),
            /** Whether an account can be looked up from a name or a link to pre-fill the form. */
            canLookup: z.boolean(),
            /** The form as numbered steps (empty = just the fields). */
            groups: z.array(z.object({ title: z.string(), description: z.string().optional(), keys: z.array(z.string()), optional: z.boolean().optional() })),
            /** Standing links for the form (the platform's own list of the operator's accounts). */
            links: z.array(linkSchema),
        })
        .nullable(),
    /** Present when the credentials of the connected bot can be replaced (a lost private key). */
    rotate: z.object({ fields: z.array(configFieldSchema), instructions: z.array(z.string()), links: z.array(linkSchema) }).nullable(),
});

const repoInput = platformInput.extend({ repositoryFullName: z.string().max(200) });

export const codeHostContract = oc.tag('Code host').prefix('/code-host').router({
    platforms: oc
        .route({ method: 'GET', path: '/platforms', summary: 'Installed platforms: what each can do and whether it is connected' })
        .input(z.object({}))
        .output(z.object({ platforms: z.array(platformSummarySchema) })),
    status: oc
        .route({ method: 'GET', path: '/status', summary: 'A platform: bot, installations, repositories, work scopes' })
        .input(platformInput)
        .output(hostStatusSchema),
    scopes: oc
        .route({ method: 'GET', path: '/scopes', summary: 'Work scopes (repositories, projects) of every source-of-work platform' })
        .input(z.object({}))
        .output(z.object({ scopes: z.array(workScopeSchema.extend({ platform: z.string(), platformName: z.string() })) })),
    repositories: oc
        .route({ method: 'GET', path: '/repositories', summary: 'Repositories of a code platform (what a work scope can be bound to)' })
        .input(platformInput)
        .output(z.object({ repositories: z.array(z.object({ fullName: z.string(), private: z.boolean(), defaultBranch: z.string().nullable() })) })),
    botCheckName: oc
        .route({ method: 'GET', path: '/bot/check-name', summary: 'Validate a bot name and check it is free on the host' })
        .input(platformInput.extend({ name: z.string().max(60) }))
        .output(z.object({ ok: z.boolean(), slug: z.string().optional(), reason: z.string().optional(), available: z.boolean().optional() })),
    startRegistration: oc
        .route({ method: 'POST', path: '/registration/start', summary: 'Start registering the bot on the host' })
        .input(platformInput.extend({ botName: z.string().max(60), features: z.array(z.enum(['projects'])).optional() }))
        .output(z.object({ kind: z.literal('form-post'), action: z.string(), fields: z.record(z.string(), z.string()), state: z.string() })),
    connectExisting: oc
        .route({ method: 'POST', path: '/registration/connect', summary: 'Use a bot that already exists on the host (credentials are verified first)' })
        .input(platformInput.extend({ values: z.record(z.string(), z.string().max(8000)) }))
        .output(z.object({ bot: botSchema, warnings: z.array(z.string()) })),
    lookupExisting: oc
        .route({ method: 'POST', path: '/registration/lookup', summary: 'Find an existing account from a name or a link, to pre-fill the connect form' })
        .input(platformInput.extend({ ref: z.string().max(300) }))
        .output(z.object({ values: z.record(z.string(), z.string()), summary: z.string(), links: z.array(linkSchema) })),
    rotateCredentials: oc
        .route({ method: 'POST', path: '/registration/rotate', summary: 'Replace the credentials of the connected bot (the new ones are verified first)' })
        .input(platformInput.extend({ values: z.record(z.string(), z.string().max(8000)) }))
        .output(z.object({ bot: botSchema, warnings: z.array(z.string()) })),
    setAssignee: oc
        .route({ method: 'POST', path: '/bot/assignee', summary: 'Link (or clear) the account whose assignment hands work to the bot' })
        .input(platformInput.extend({ personId: z.number().int().positive().nullable() }))
        .output(z.object({ bot: botSchema })),
    disconnectSpeaker: oc
        .route({ method: 'POST', path: '/speaker/disconnect', summary: 'Stop speaking as a connected account (the App speaks again)' })
        .input(platformInput)
        .output(z.object({ disconnected: z.boolean() })),
    enable: oc
        .route({ method: 'POST', path: '/enable', summary: 'Turn a platform on (platforms start off; connecting a bot also turns it on)' })
        .input(z.object({ platform: z.string().max(64) }))
        .output(z.object({ enabled: z.boolean() })),
    refresh: oc
        .route({ method: 'POST', path: '/refresh', summary: 'Re-read installations and repositories (normally event driven)' })
        .input(platformInput)
        .output(z.object({ installations: z.number(), repositories: z.number() })),
    people: oc
        .route({ method: 'GET', path: '/people', summary: 'Real people who can be picked' })
        .input(platformInput)
        .output(z.object({ people: z.array(personSchema) })),
    workItems: oc
        .route({ method: 'GET', path: '/work-items', summary: 'Open issues or pull requests of an accessible repository' })
        .input(repoInput.extend({ kind: z.enum(['issue', 'pull_request']) }))
        .output(z.object({ items: z.array(workItemSchema) })),
    labels: oc
        .route({ method: 'GET', path: '/labels', summary: 'Labels of a repository' })
        .input(repoInput)
        .output(z.object({ labels: z.array(z.string()) })),
    branches: oc
        .route({ method: 'GET', path: '/branches', summary: 'Branches of a repository' })
        .input(repoInput)
        .output(z.object({ branches: z.array(z.string()) })),
    projects: oc
        .route({ method: 'GET', path: '/projects', summary: 'Projects (boards) of the installed accounts' })
        .input(platformInput)
        .output(z.object({ projects: z.array(projectSchema) })),
    deliveries: oc
        .route({ method: 'GET', path: '/deliveries', summary: 'Recent webhook deliveries and what each one did (or why it did nothing)' })
        .input(platformInput.extend({ limit: z.coerce.number().int().min(1).max(200).default(25) }))
        .output(
            z.object({
                deliveries: z.array(
                    z.object({
                        deliveryId: z.string(),
                        sourcePlugin: z.string(),
                        event: z.string(),
                        action: z.string().nullable(),
                        repositoryFullName: z.string().nullable(),
                        outcome: z.enum(['created', 'ignored', 'rejected', 'refreshed', 'answered']).nullable(),
                        reason: z.string().nullable(),
                        jobId: z.string().nullable(),
                        receivedAt: z.string(),
                    }),
                ),
            }),
        ),
});

export type CodeHostContract = typeof codeHostContract;
