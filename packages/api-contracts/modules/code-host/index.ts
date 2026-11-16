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
    /** Where the App's own settings (permissions, keys) live; organization Apps use the org settings page. */
    appSettingsUrl: z.string().nullable().optional(),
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
    /** Effective App permissions and events, when the platform can report them (GitHub). */
    appPermissions: z.record(z.string(), z.string()).nullable().optional(),
    appEvents: z.array(z.string()).nullable().optional(),
    /** Optional feature packs requested for this bot. */
    features: z.array(z.string()).nullable().optional(),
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
const itemKindSchema = z.enum(['issue', 'pull_request']);
const itemInput = platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive(), kind: itemKindSchema });
const graphNodeSchema = z.object({
    ref: z.string(),
    number: z.number().nullable(),
    title: z.string(),
    url: z.string(),
    kind: itemKindSchema,
    state: z.string().nullable(),
});

export const codeHostContract = oc.tag('Code host').prefix('/code-host').router({
    platforms: oc
        .route({ method: 'GET', path: '/platforms', summary: 'Installed platforms: what each can do and whether it is connected' })
        .input(z.object({}))
        .output(z.object({ platforms: z.array(platformSummarySchema) })),
    status: oc
        .route({ method: 'GET', path: '/status', summary: 'A platform: bot, installations, repositories, work scopes' })
        .input(platformInput)
        .output(hostStatusSchema),
    operations: oc
        .route({ method: 'GET', path: '/operations', summary: 'Optional operational surfaces of one repository (Actions, deployments, releases, security)' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(
            z
                .object({
                    repository: z.string(),
                    actions: z.array(z.object({ id: z.number(), name: z.string(), status: z.string(), conclusion: z.string().nullable(), url: z.string().nullable(), createdAt: z.string(), /** GitHub `run_attempt`: 1 for the first try. */ attempt: z.number() })),
                    deployments: z.array(z.object({ id: z.number(), environment: z.string(), ref: z.string(), state: z.string(), url: z.string().nullable(), createdAt: z.string() })),
                    releases: z.array(z.object({ tag: z.string(), name: z.string(), publishedAt: z.string().nullable(), url: z.string() })),
                    security: z.object({ dependabot: z.number().nullable(), codeScanning: z.number().nullable(), secretScanning: z.number().nullable(), notes: z.array(z.string()), dependabotAlerts: z.array(z.object({ number: z.number(), packageName: z.string(), severity: z.string(), summary: z.string(), url: z.string().nullable() })), codeScanningAlerts: z.array(z.object({ number: z.number(), rule: z.string(), severity: z.string(), description: z.string(), url: z.string().nullable() })), secretScanningAlerts: z.array(z.object({ number: z.number(), secretType: z.string(), validity: z.string(), url: z.string().nullable() })) }),
                })
                .nullable(),
        ),
    operationAction: oc
        .route({ method: 'POST', path: '/operations/action', summary: 'Re-run or cancel one Actions workflow run' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), action: z.enum(['rerun', 'rerun_failed', 'cancel']), runId: z.number().int().positive() }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    workflows: oc
        .route({ method: 'GET', path: '/operations/workflows', summary: 'Workflows that can be dispatched by hand' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(z.object({ workflows: z.array(z.object({ id: z.number(), name: z.string(), path: z.string(), state: z.string() })) }).nullable()),
    dispatchWorkflow: oc
        .route({ method: 'POST', path: '/operations/workflows/dispatch', summary: 'Run one workflow on a ref with its inputs' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                workflowId: z.string().trim().min(1).max(300),
                ref: z.string().trim().min(1).max(300),
                inputs: z.record(z.string(), z.string().max(500)).optional(),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), runId: z.number().nullable(), url: z.string().nullable() })),
    releases: oc
        .route({ method: 'GET', path: '/operations/releases', summary: 'Releases of a repository, newest first, with draft and pre-release state' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300).optional(), limit: z.coerce.number().int().min(1).max(30).default(10) }))
        .output(
            z
                .object({
                    releases: z.array(z.object({ tag: z.string(), name: z.string(), draft: z.boolean(), prerelease: z.boolean(), publishedAt: z.string().nullable(), url: z.string() })),
                })
                .nullable(),
        ),
    createRelease: oc
        .route({ method: 'POST', path: '/operations/releases/create', summary: 'Publish a release, or a draft, on a tag' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                tag: z.string().trim().min(1).max(200),
                name: z.string().trim().max(300).optional(),
                body: z.string().max(20_000).optional(),
                draft: z.boolean().default(false),
                prerelease: z.boolean().default(false),
            }),
        )
        .output(
            z.object({
                ok: z.boolean(),
                message: z.string().nullable(),
                release: z.object({ tag: z.string(), name: z.string(), draft: z.boolean(), prerelease: z.boolean(), publishedAt: z.string().nullable(), url: z.string() }).nullable(),
            }),
        ),
    deployments: oc
        .route({ method: 'GET', path: '/operations/deployments', summary: 'Deployments of a repository with the state of their latest status' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300).optional(), limit: z.coerce.number().int().min(1).max(30).default(10) }))
        .output(
            z
                .object({
                    deployments: z.array(z.object({ id: z.number(), environment: z.string(), ref: z.string(), state: z.string(), url: z.string().nullable(), createdAt: z.string() })),
                })
                .nullable(),
        ),
    runJobs: oc
        .route({ method: 'GET', path: '/operations/run-jobs', summary: 'Jobs and steps of one Actions workflow run' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), runId: z.coerce.number().int().positive() }))
        .output(
            z
                .object({
                    jobs: z.array(
                        z.object({
                            id: z.number(),
                            name: z.string(),
                            status: z.string(),
                            conclusion: z.string().nullable(),
                            startedAt: z.string().nullable(),
                            completedAt: z.string().nullable(),
                            url: z.string().nullable(),
                            steps: z.array(z.object({ number: z.number(), name: z.string(), status: z.string(), conclusion: z.string().nullable() })),
                        }),
                    ),
                })
                .nullable(),
        ),
    runLogs: oc
        .route({ method: 'GET', path: '/operations/run-logs', summary: 'Bounded log excerpt of the job that failed in a workflow run' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                runId: z.coerce.number().int().positive(),
                /** Read this job instead of the first failed one. */
                jobId: z.coerce.number().int().positive().optional(),
                maxChars: z.coerce.number().int().min(500).max(12_000).optional(),
            }),
        )
        .output(
            z
                .object({
                    jobId: z.number().nullable(),
                    jobName: z.string().nullable(),
                    jobUrl: z.string().nullable(),
                    excerpt: z.string(),
                    truncated: z.boolean(),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    checks: oc
        .route({ method: 'GET', path: '/operations/checks', summary: 'Check runs on a ref (a branch, tag, commit SHA or a pull request head)' })
        // Optional: the contract smoke calls every GET without input, and an unspecified ref only means "nothing to list".
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300).optional(), ref: z.string().trim().min(1).max(300).optional() }))
        .output(z.object({ ref: z.string(), checks: z.array(z.object({ id: z.number(), name: z.string(), state: z.string(), conclusion: z.string().nullable(), url: z.string().nullable(), summary: z.string().nullable() })) }).nullable()),
    checkAnnotations: oc
        .route({ method: 'GET', path: '/operations/check-annotations', summary: 'Inline annotations of one check run (file, line, level, message)' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), checkRunId: z.coerce.number().int().positive() }))
        .output(
            z
                .object({
                    checkRunId: z.number(),
                    total: z.number(),
                    annotations: z.array(
                        z.object({ file: z.string(), line: z.number(), endLine: z.number(), level: z.string(), title: z.string().nullable(), message: z.string() }),
                    ),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    pullRequestReviews: oc
        .route({ method: 'GET', path: '/operations/reviews', summary: 'Reviews on the most recently updated pull requests' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300).optional(), limit: z.coerce.number().int().min(1).max(20).default(5) }))
        .output(
            z
                .object({
                    reviews: z.array(
                        z.object({ number: z.number(), title: z.string(), author: z.string(), state: z.string(), submittedAt: z.string().nullable(), body: z.string(), url: z.string() }),
                    ),
                })
                .nullable(),
        ),
    reviewThreads: oc
        .route({ method: 'GET', path: '/operations/review-threads', summary: 'Inline review threads of a pull request, with their comments' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive() }))
        .output(
            z
                .object({
                    threads: z.array(
                        z.object({
                            id: z.string(),
                            path: z.string(),
                            line: z.number().nullable(),
                            resolved: z.boolean(),
                            outdated: z.boolean(),
                            comments: z.array(
                                z.object({
                                    id: z.string(),
                                    databaseId: z.number().nullable(),
                                    author: z.string(),
                                    body: z.string(),
                                    createdAt: z.string().nullable(),
                                    url: z.string().nullable(),
                                }),
                            ),
                        }),
                    ),
                })
                .nullable(),
        ),
    replyReviewThread: oc
        .route({ method: 'POST', path: '/operations/review-threads/reply', summary: 'Reply in one inline review thread as the bot' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), threadId: z.string().trim().min(1).max(300), body: z.string().trim().min(1).max(10_000) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), url: z.string().nullable() })),
    resolveReviewThread: oc
        .route({ method: 'POST', path: '/operations/review-threads/resolve', summary: 'Resolve or unresolve one inline review thread' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), threadId: z.string().trim().min(1).max(300), resolved: z.boolean() }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    issueLabel: oc
        .route({ method: 'POST', path: '/operations/labels', summary: 'Add or remove one label on an issue or pull request' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), issueNumber: z.number().int().positive(), label: z.string().trim().min(1).max(200), action: z.enum(['add', 'remove']) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    mergePullRequest: oc
        .route({ method: 'POST', path: '/operations/pull-request/merge', summary: 'Merge a pull request (merge, squash or rebase)' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                number: z.number().int().positive(),
                method: z.enum(['merge', 'squash', 'rebase']),
                title: z.string().trim().max(300).optional(),
                message: z.string().trim().max(2000).optional(),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    setItemState: oc
        .route({ method: 'POST', path: '/operations/state', summary: 'Close or reopen an issue or pull request' })
        .input(itemInput.extend({ state: z.enum(['open', 'closed']) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    transferIssue: oc
        .route({ method: 'POST', path: '/issues/transfer', summary: 'Move an issue to another repository of the same host' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive(), targetRepository: z.string().trim().min(3).max(300) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), url: z.string().nullable() })),
    closeIssueWithComment: oc
        .route({ method: 'POST', path: '/issues/close-with-comment', summary: 'Close an issue or pull request, leaving one comment that explains why' })
        .input(itemInput.extend({ body: z.string().trim().min(1).max(10_000) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    assignableUsers: oc
        .route({ method: 'GET', path: '/operations/assignees', summary: 'People who can be assigned an issue or pull request' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(z.object({ users: z.array(z.object({ login: z.string(), avatarUrl: z.string().nullable() })) }).nullable()),
    assignItem: oc
        .route({ method: 'POST', path: '/operations/assignee', summary: 'Assign or unassign one person on an issue or pull request' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive(), login: z.string().trim().min(1).max(100), action: z.enum(['add', 'remove']) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    milestones: oc
        .route({ method: 'GET', path: '/operations/milestones', summary: 'Milestones of one repository' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(z.object({ milestones: z.array(z.object({ number: z.number(), title: z.string(), state: z.string(), dueOn: z.string().nullable() })) }).nullable()),
    createIssue: oc
        .route({ method: 'POST', path: '/issues/create', summary: 'Open an issue with its labels, assignee and milestone' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                title: z.string().trim().min(1).max(300),
                body: z.string().max(20_000).default(''),
                labels: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
                /** Issue type (Jira), when the platform has them. */
                type: z.string().trim().min(1).max(100).optional(),
                /** Priority in the platform's own vocabulary (Jira: Highest, High, Medium, Low, Lowest). */
                priority: z.string().trim().min(1).max(100).optional(),
                assignee: z.string().trim().min(1).max(100).optional(),
                milestone: z.number().int().positive().nullable().optional(),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), number: z.number().nullable(), url: z.string().nullable() })),
    issueTemplates: oc
        .route({ method: 'GET', path: '/issues/templates', summary: 'Issue templates of a repository (markdown templates and issue forms)' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(
            z
                .object({
                    templates: z.array(
                        z.object({
                            id: z.string(),
                            name: z.string(),
                            description: z.string().nullable(),
                            title: z.string().nullable(),
                            labels: z.array(z.string()),
                            body: z.string(),
                            fields: z.array(
                                z.object({
                                    id: z.string(),
                                    label: z.string(),
                                    type: z.string(),
                                    required: z.boolean(),
                                    description: z.string().nullable(),
                                    options: z.array(z.string()),
                                }),
                            ),
                        }),
                    ),
                })
                .nullable(),
        ),
    createIssueFromTemplate: oc
        .route({ method: 'POST', path: '/issues/from-template', summary: 'Open an issue from one of the repository issue templates' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                /** The template file name (`bug.yml`). */
                templateId: z.string().trim().min(1).max(200),
                title: z.string().trim().min(1).max(300).optional(),
                /** Form values keyed by field id. A required field that is missing is refused. */
                fields: z.record(z.string(), z.string().max(10_000)).optional(),
                labels: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), number: z.number().nullable(), url: z.string().nullable() })),
    pullRequestAutoMerge: oc
        .route({ method: 'GET', path: '/operations/pull-request/auto-merge', summary: 'Whether a pull request is set to merge by itself, and how' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.coerce.number().int().positive() }))
        .output(
            z
                .object({
                    number: z.number(),
                    enabled: z.boolean(),
                    method: z.string().nullable(),
                    enabledBy: z.string().nullable(),
                    mergeable: z.boolean().nullable(),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    setPullRequestAutoMerge: oc
        .route({ method: 'POST', path: '/operations/pull-request/auto-merge', summary: 'Turn auto-merge on (with a method) or off on a pull request' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                number: z.number().int().positive(),
                enabled: z.boolean(),
                method: z.enum(['merge', 'squash', 'rebase']).optional(),
            }),
        )
        .output(
            z.object({
                ok: z.boolean(),
                message: z.string().nullable(),
                state: z.object({ number: z.number(), enabled: z.boolean(), method: z.string().nullable(), enabledBy: z.string().nullable(), mergeable: z.boolean().nullable(), notes: z.array(z.string()) }).nullable(),
            }),
        ),
    branchProtection: oc
        .route({ method: 'GET', path: '/operations/branch-protection', summary: 'Read-only summary of a branch protection rule (checks, reviews, restrictions)' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), branch: z.string().trim().min(1).max(300).optional() }))
        .output(
            z
                .object({
                    branch: z.string(),
                    protected: z.boolean(),
                    requiredChecks: z.object({ strict: z.boolean(), contexts: z.array(z.string()) }),
                    requiredReviews: z.object({ count: z.number(), dismissStale: z.boolean(), requireCodeOwners: z.boolean(), requireLastPushApproval: z.boolean() }).nullable(),
                    enforceAdmins: z.boolean(),
                    restrictions: z.object({ users: z.array(z.string()), teams: z.array(z.string()), apps: z.array(z.string()) }).nullable(),
                    allowForcePushes: z.boolean().nullable(),
                    requiredLinearHistory: z.boolean().nullable(),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    pullRequestApprovalRules: oc
        .route({ method: 'GET', path: '/operations/pull-request/approvals', summary: 'Approval rules and current approvals of one merge request' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.coerce.number().int().positive() }))
        .output(
            z
                .object({
                    number: z.number(),
                    approvalsRequired: z.number(),
                    approvalsLeft: z.number(),
                    approvedBy: z.array(z.string()),
                    rules: z.array(
                        z.object({
                            id: z.number().nullable(),
                            name: z.string(),
                            approvalsRequired: z.number(),
                            approvedBy: z.array(z.string()),
                            eligible: z.array(z.string()),
                            remaining: z.number(),
                        }),
                    ),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    triageWorkItems: oc
        .route({ method: 'GET', path: '/work-items/triage', summary: 'Open issues with labels, assignees and age, for triage' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), limit: z.coerce.number().int().min(1).max(100).default(30) }))
        .output(
            z
                .object({
                    items: z.array(
                        z.object({
                            number: z.number(),
                            title: z.string(),
                            url: z.string(),
                            author: z.string().nullable(),
                            labels: z.array(z.string()),
                            assignees: z.array(z.string()),
                            createdAt: z.string(),
                            updatedAt: z.string(),
                        }),
                    ),
                })
                .nullable(),
        ),
    startIssueTriage: oc
        .route({ method: 'POST', path: '/issues/triage', summary: 'Start an issue_triage job for one issue' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive(), title: z.string().max(300).optional(), url: z.string().url().optional() }))
        .output(z.object({ jobId: z.string(), created: z.boolean() })),
    bulkTriageIssues: oc
        .route({ method: 'POST', path: '/issues/triage/bulk', summary: 'Start one issue_triage job per selected issue, in order, skipping a revision already triaged' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                issues: z
                    .array(
                        z.object({
                            number: z.number().int().positive(),
                            title: z.string().max(300).optional(),
                            url: z.string().url().optional(),
                            /** The issue revision the person saw; the same revision is only ever triaged once. */
                            updatedAt: z.string().max(40).optional(),
                        }),
                    )
                    .min(1)
                    .max(20),
            }),
        )
        .output(
            z.object({
                results: z.array(
                    z.object({
                        number: z.number(),
                        jobId: z.string().nullable(),
                        created: z.boolean(),
                        skipped: z.boolean(),
                        reason: z.string().nullable(),
                    }),
                ),
            }),
        ),
    triageSuggestions: oc
        .route({ method: 'GET', path: '/issues/triage/suggestions', summary: 'Parsed triage blocks of succeeded triage jobs, newest per issue' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), limit: z.coerce.number().int().min(1).max(50).default(30) }))
        .output(
            z
                .object({
                    suggestions: z.array(
                        z.object({
                            number: z.number(),
                            jobId: z.string(),
                            priority: z.enum(['P0', 'P1', 'P2', 'P3']),
                            labels: z.array(z.string()),
                            assignee: z.string().nullable(),
                            rationale: z.string(),
                            resultAt: z.string(),
                        }),
                    ),
                })
                .nullable(),
        ),
    reviewPullRequestNow: oc
        .route({ method: 'POST', path: '/pull-requests/review-now', summary: 'Start a code_reviewer job for one pull request (deduplicated per head commit)' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive(), title: z.string().max(300).optional(), url: z.string().url().optional() }))
        .output(z.object({ jobId: z.string(), created: z.boolean() })),
    applyIssueTriage: oc
        .route({ method: 'POST', path: '/issues/triage/apply', summary: 'Apply triage: labels, assignee and a priority label (each action reports its own result)' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                number: z.number().int().positive(),
                labels: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
                assignee: z.string().trim().min(1).max(100).nullable().optional(),
                priorityLabel: z.string().trim().min(1).max(200).nullable().optional(),
            }),
        )
        .output(
            z.object({
                results: z.array(z.object({ action: z.enum(['priority', 'label', 'assignee']), target: z.string(), ok: z.boolean(), message: z.string().nullable() })),
            }),
        ),
    duplicateIssues: oc
        .route({ method: 'POST', path: '/issues/duplicates', summary: 'Open issues whose title/body overlap the given text, best match first' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                title: z.string().trim().min(1).max(300),
                body: z.string().max(20_000).optional(),
                number: z.number().int().positive().optional(),
                limit: z.number().int().min(1).max(20).default(5),
            }),
        )
        .output(
            z.object({
                issues: z.array(
                    z.object({
                        number: z.number(),
                        title: z.string(),
                        url: z.string(),
                        score: z.number(),
                        confidence: z.enum(['high', 'medium', 'low']),
                        sharedTerms: z.array(z.string()),
                        updatedAt: z.string(),
                    }),
                ),
            }),
        ),
    codeOwners: oc
        .route({ method: 'GET', path: '/operations/codeowners', summary: 'CODEOWNERS rules from a ref, applied to a pull request or to explicit paths' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                ref: z.string().trim().min(1).max(300).optional(),
                number: z.coerce.number().int().positive().optional(),
            }),
        )
        .output(
            z
                .object({
                    ref: z.string(),
                    source: z.string().nullable(),
                    missing: z.boolean(),
                    files: z.array(z.string()),
                    owners: z.array(z.string()),
                    rules: z.array(z.object({ pattern: z.string(), owners: z.array(z.string()) })),
                    truncated: z.boolean(),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    requestReviewers: oc
        .route({ method: 'POST', path: '/operations/request-reviewers', summary: 'Request reviewers on a pull request' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                number: z.number().int().positive(),
                logins: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), requested: z.array(z.string()) })),
    projectFields: oc
        .route({ method: 'GET', path: '/projects/fields', summary: 'Projects (v2) boards with their fields; `after` pages through boards' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), after: z.string().max(300).optional() }))
        .output(
            z
                .object({
                    projects: z.array(
                        z.object({
                            id: z.string(),
                            title: z.string(),
                            url: z.string(),
                            owner: z.string(),
                            fields: z.array(
                                z.object({
                                    id: z.string(),
                                    name: z.string(),
                                    type: z.string(),
                                    options: z.array(z.object({ id: z.string(), name: z.string() })),
                                    iterations: z.array(z.object({ id: z.string(), title: z.string(), startDate: z.string(), duration: z.number() })).optional(),
                                }),
                            ),
                        }),
                    ),
                    notes: z.array(z.string()),
                    nextCursor: z.string().nullable(),
                })
                .nullable(),
        ),
    moveProjectItem: oc
        .route({ method: 'POST', path: '/projects/move', summary: 'Move an issue or pull request to another option of a single-select field' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                number: z.number().int().positive(),
                kind: itemKindSchema,
                projectId: z.string().trim().min(1).max(200),
                fieldId: z.string().trim().min(1).max(200),
                optionId: z.string().trim().min(1).max(200),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    setProjectItemField: oc
        .route({ method: 'POST', path: '/projects/field', summary: 'Write a text, number, date, iteration or single-select field on a board item' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                number: z.number().int().positive(),
                kind: itemKindSchema,
                projectId: z.string().trim().min(1).max(200),
                fieldId: z.string().trim().min(1).max(200),
                value: z.union([
                    z.object({ optionId: z.string().trim().min(1).max(200) }),
                    z.object({ iterationId: z.string().trim().min(1).max(200) }),
                    z.object({ text: z.string().max(1000) }),
                    z.object({ number: z.number() }),
                    z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD') }),
                ]),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    bulkMoveProjectItems: oc
        .route({ method: 'POST', path: '/projects/bulk-move', summary: 'Write the same board field on several items (bounded batch)' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                items: z.array(z.object({ number: z.number().int().positive(), kind: itemKindSchema })).min(1).max(20),
                projectId: z.string().trim().min(1).max(200),
                fieldId: z.string().trim().min(1).max(200),
                value: z.union([
                    z.object({ optionId: z.string().trim().min(1).max(200) }),
                    z.object({ iterationId: z.string().trim().min(1).max(200) }),
                    z.object({ text: z.string().max(1000) }),
                    z.object({ number: z.number() }),
                    z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD') }),
                ]),
            }),
        )
        .output(z.object({ results: z.array(z.object({ number: z.number(), ok: z.boolean(), message: z.string().nullable() })) })),
    addProjectItem: oc
        .route({ method: 'POST', path: '/projects/items', summary: 'Add an existing issue/PR to a project, or create a draft issue on it' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                projectId: z.string().trim().min(1).max(200),
                /** An existing issue or pull request. Omit it to create a draft issue with `title`/`body`. */
                number: z.number().int().positive().optional(),
                kind: itemKindSchema.optional(),
                title: z.string().trim().min(1).max(300).optional(),
                body: z.string().max(20_000).optional(),
                /** Written right after the item exists; a refused value is reported in `notes`. */
                fieldDefaults: z
                    .array(
                        z.object({
                            fieldId: z.string().trim().min(1).max(200),
                            value: z.union([
                                z.object({ optionId: z.string().trim().min(1).max(200) }),
                                z.object({ iterationId: z.string().trim().min(1).max(200) }),
                                z.object({ text: z.string().max(1000) }),
                                z.object({ number: z.number() }),
                                z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD') }),
                            ]),
                        }),
                    )
                    .max(10)
                    .default([]),
            }),
        )
        .output(
            z.object({
                ok: z.boolean(),
                message: z.string().nullable(),
                itemId: z.string().nullable(),
                url: z.string().nullable(),
                draft: z.boolean(),
                notes: z.array(z.string()),
            }),
        ),
    submitPullRequestReview: oc
        .route({ method: 'POST', path: '/operations/pull-request/review', summary: 'Approve, request changes on or comment on a pull request' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                number: z.number().int().positive(),
                event: z.enum(['approve', 'request_changes', 'comment']),
                body: z.string().max(10_000).optional(),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), state: z.string().nullable(), url: z.string().nullable() })),
    revokePullRequestReview: oc
        .route({ method: 'POST', path: '/operations/pull-request/review/revoke', summary: 'Withdraw an approval already given on a pull request' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive() }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    transitions: oc
        .route({ method: 'GET', path: '/tickets/transitions', summary: 'Statuses a ticket can move to right now' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(1).max(300), number: z.coerce.number().int().positive() }))
        .output(z.object({ transitions: z.array(z.object({ id: z.string(), name: z.string(), to: z.string().nullable() })) }).nullable()),
    transitionItem: oc
        .route({ method: 'POST', path: '/tickets/transition', summary: 'Move a ticket through one of its transitions' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(1).max(300),
                number: z.number().int().positive(),
                transitionId: z.string().trim().min(1).max(100),
                comment: z.string().trim().max(10_000).optional(),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    addWorkItemComment: oc
        .route({ method: 'POST', path: '/work-items/comment', summary: 'Post one comment on a ticket as the bot' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(1).max(300), number: z.number().int().positive(), body: z.string().trim().min(1).max(10_000) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), url: z.string().nullable() })),
    mirrorTicket: oc
        .route({ method: 'POST', path: '/tickets/mirror', summary: 'Create (once) a mirrored ticket on a linked platform, with a link back on both' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(1).max(300),
                number: z.number().int().positive(),
                targetPlatform: z.string().min(1).max(64),
                targetScope: z.string().trim().min(1).max(300),
            }),
        )
        .output(
            z.object({
                ok: z.boolean(),
                message: z.string().nullable(),
                deduped: z.boolean(),
                target: z.object({ platform: z.string(), scope: z.string(), number: z.number(), url: z.string() }).nullable(),
            }),
        ),
    mirrorStatus: oc
        .route({ method: 'GET', path: '/tickets/mirror', summary: 'Mirrors of one ticket, with the status on both platforms' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(1).max(300), number: z.coerce.number().int().positive() }))
        .output(
            z
                .object({
                    status: z.string().nullable(),
                    mirrors: z.array(
                        z.object({
                            platform: z.string(),
                            repositoryFullName: z.string(),
                            number: z.number(),
                            url: z.string().nullable(),
                            status: z.string().nullable(),
                        }),
                    ),
                })
                .nullable(),
        ),
    health: oc
        .route({ method: 'GET', path: '/health', summary: 'Auth, webhook and permission health of each integration' })
        .input(platformInput)
        .output(
            z.object({
                platforms: z.array(
                    z.object({
                        platform: z.string(),
                        platformName: z.string(),
                        auth: z.object({ ok: z.boolean(), message: z.string() }),
                        webhook: z
                            .object({ event: z.string(), outcome: z.string().nullable(), reason: z.string().nullable(), receivedAt: z.string() })
                            .nullable(),
                        permissions: z.object({ granted: z.array(z.string()), gaps: z.array(z.object({ permission: z.string(), effect: z.string() })) }),
                        recentErrors: z.array(z.object({ at: z.string(), message: z.string() })),
                    }),
                ),
            }),
        ),
    permissionWizard: oc
        .route({ method: 'GET', path: '/permissions/wizard', summary: 'Missing permissions per repository and the steps to grant them' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(1).max(300).optional() }))
        .output(
            z.object({
                platforms: z.array(
                    z.object({
                        platform: z.string(),
                        platformName: z.string(),
                        scope: z.string().nullable(),
                        granted: z.array(z.string()),
                        gaps: z.array(z.object({ permission: z.string(), effect: z.string() })),
                        steps: z.array(z.object({ title: z.string(), detail: z.string(), url: z.string().nullable() })),
                        notes: z.array(z.string()),
                    }),
                ),
            }),
        ),
    permissionMatrix: oc
        .route({ method: 'GET', path: '/permissions/matrix', summary: 'Effective App permission per repository, with what each missing grant blocks' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(1).max(300).optional() }))
        .output(
            z
                .object({
                    repositories: z.array(
                        z.object({
                            repository: z.string(),
                            installationId: z.number(),
                            private: z.boolean(),
                            permissions: z.record(z.string(), z.string().nullable()),
                            missing: z.array(z.object({ permission: z.string(), effect: z.string() })),
                            notes: z.array(z.string()),
                        }),
                    ),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    setItemMilestone: oc
        .route({ method: 'POST', path: '/operations/milestone', summary: 'Set or clear the milestone of an issue or pull request' })
        .input(itemInput.extend({ milestone: z.number().int().positive().nullable() }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    resolveSecretScanningAlert: oc
        .route({ method: 'POST', path: '/operations/secret-scanning/resolve', summary: 'Resolve one secret-scanning alert' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), alertNumber: z.number().int().positive(), resolution: z.enum(['false_positive', 'wont_fix', 'revoked', 'used_in_tests']) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    dismissCodeScanningAlert: oc
        .route({ method: 'POST', path: '/operations/code-scanning/dismiss', summary: 'Dismiss one code-scanning alert' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), alertNumber: z.number().int().positive(), reason: z.enum(['false positive', "won't fix", 'used in tests']) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    dismissDependabotAlert: oc
        .route({ method: 'POST', path: '/operations/dependabot/dismiss', summary: 'Dismiss one Dependabot alert' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), alertNumber: z.number().int().positive(), reason: z.enum(['fix_started', 'inaccurate', 'no_bandwidth', 'not_used', 'tolerable_risk']) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    investigateRun: oc
        .route({ method: 'POST', path: '/operations/investigate-run', summary: 'Start an investigator job for one Actions workflow run' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                runId: z.number().int().positive(),
                name: z.string().max(200).optional(),
                url: z.string().url().optional(),
                /** Bounded log excerpt of the failed job, handed to the investigator as evidence. */
                logExcerpt: z.string().max(12_000).optional(),
            }),
        )
        .output(z.object({ jobId: z.string(), created: z.boolean() })),
    discussions: oc
        .route({ method: 'GET', path: '/discussions', summary: 'Recent discussions of one repository' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(z.object({ discussions: z.array(z.object({ number: z.number(), title: z.string(), url: z.string(), category: z.string(), comments: z.number(), answered: z.boolean(), updatedAt: z.string() })) }).nullable()),
    discussionCategories: oc
        .route({ method: 'GET', path: '/discussions/categories', summary: 'Categories a new discussion can use' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(z.object({ categories: z.array(z.object({ id: z.string(), name: z.string() })) }).nullable()),
    createDiscussion: oc
        .route({ method: 'POST', path: '/discussions/create', summary: 'Start a repository discussion as the bot' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), categoryId: z.string().min(1).max(200), title: z.string().trim().min(3).max(300), body: z.string().trim().min(1).max(20_000) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable(), url: z.string().nullable() })),
    discussionTriage: oc
        .route({ method: 'GET', path: '/discussions/triage', summary: 'Unanswered or old discussions, oldest first' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), olderThanDays: z.coerce.number().int().min(1).max(365).default(7) }))
        .output(
            z
                .object({
                    discussions: z.array(
                        z.object({
                            number: z.number(),
                            title: z.string(),
                            url: z.string(),
                            category: z.string(),
                            comments: z.number(),
                            answered: z.boolean(),
                            isQuestion: z.boolean(),
                            createdAt: z.string(),
                            updatedAt: z.string(),
                            ageDays: z.number(),
                        }),
                    ),
                })
                .nullable(),
        ),
    draftDiscussionReply: oc
        .route({ method: 'POST', path: '/discussions/draft', summary: 'A starting point for a discussion reply, to be edited before posting' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), discussionNumber: z.number().int().positive() }))
        .output(z.object({ draft: z.string() })),
    replyToDiscussion: oc
        .route({ method: 'POST', path: '/discussions/reply', summary: 'Reply in a repository discussion as the bot' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), discussionNumber: z.number().int().positive(), body: z.string().trim().min(1).max(20_000) }))
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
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
        .input(
            platformInput.extend({
                botName: z.string().max(60),
                /** Optional organization/user login under which to create the App; omitted = the signed-in account. */
                owner: z.string().trim().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, 'Use a GitHub organization or user login').optional(),
                /** Optional capability packs to request in the App manifest. */
                features: z.array(z.string().trim().regex(/^[a-z][a-z0-9-]{1,30}$/)).max(20).optional(),
            }),
        )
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
    search: oc
        .route({ method: 'GET', path: '/work-items/search', summary: 'One query across every work-source platform, grouped and bounded' })
        .input(z.object({ query: z.string().trim().min(1).max(200), limit: z.coerce.number().int().min(1).max(20).default(10), platform: z.string().max(64).optional() }))
        .output(
            z.object({
                query: z.string(),
                groups: z.array(
                    z.object({
                        platform: z.string(),
                        platformName: z.string(),
                        items: z.array(
                            z.object({
                                scope: z.string(),
                                number: z.number(),
                                title: z.string(),
                                url: z.string(),
                                kind: z.enum(['issue', 'pull_request']),
                                state: z.string().nullable(),
                                updatedAt: z.string().nullable(),
                            }),
                        ),
                        /** What this platform could not search (a permission, a skipped scope). */
                        notes: z.array(z.string()),
                        /** Set when the platform refused the search entirely. */
                        error: z.string().nullable(),
                    }),
                ),
            }),
        ),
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
        .input(
            platformInput.extend({
                limit: z.coerce.number().int().min(1).max(200).default(25),
                outcome: z.enum(['ignored', 'rejected', 'created', 'refreshed', 'answered']).optional(),
            }),
        )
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
    outboundWebhook: oc
        .route({ method: 'GET', path: '/notifications/outbound-webhook', summary: 'Outbound webhook settings and recent deliveries' })
        .input(z.object({}))
        .output(
            z.object({
                config: z
                    .object({ url: z.string(), template: z.enum(['json', 'slack']), events: z.array(z.string()), signed: z.boolean() })
                    .nullable(),
                deliveries: z.array(
                    z.object({ id: z.string(), event: z.string(), at: z.string(), ok: z.boolean(), status: z.number().nullable(), attempts: z.number(), error: z.string().nullable() }),
                ),
            }),
        ),
    saveOutboundWebhook: oc
        .route({ method: 'POST', path: '/notifications/outbound-webhook', summary: 'Save the outbound webhook (URL, template, events, signing secret)' })
        .input(
            z.object({
                url: z.string().url().max(2000),
                template: z.enum(['json', 'slack']),
                events: z.array(z.enum(['job.failed', 'approval.requested', 'review.completed'])).min(1).max(3),
                secret: z.string().max(200).optional(),
            }),
        )
        .output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    testOutboundWebhook: oc
        .route({ method: 'POST', path: '/notifications/outbound-webhook/test', summary: 'Post a sample of one event with retries and record the delivery' })
        .input(z.object({ event: z.enum(['job.failed', 'approval.requested', 'review.completed']) }))
        .output(z.object({ ok: z.boolean(), attempts: z.number(), status: z.number().nullable(), message: z.string().nullable() })),
    resolveConflicts: oc
        .route({ method: 'POST', path: '/pull-requests/resolve-conflicts', summary: 'Start one issue_solver job to resolve a pull request conflict (deduplicated per head commit)' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.number().int().positive(), title: z.string().max(300).optional(), url: z.string().url().optional() }))
        .output(z.object({ jobId: z.string().nullable(), created: z.boolean(), message: z.string().nullable() })),
    mergeQueue: oc
        .route({ method: 'GET', path: '/merge-queue', summary: 'The repository merge queue with each pull request state' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300) }))
        .output(
            z.object({
                repository: z.string(),
                entries: z.array(
                    z.object({
                        number: z.number(),
                        position: z.number(),
                        title: z.string().nullable(),
                        url: z.string().nullable(),
                        mergeable: z.boolean().nullable(),
                        checks: z.enum(['success', 'failure', 'pending', 'none']).nullable(),
                        status: z.enum(['ready', 'waiting', 'conflict', 'checks_failing', 'closed', 'merged', 'unknown']),
                    }),
                ),
            }),
        ),
    updateMergeQueue: oc
        .route({ method: 'POST', path: '/merge-queue', summary: 'Add, remove or move one pull request in the merge queue' })
        .input(
            platformInput.extend({
                repositoryFullName: z.string().min(3).max(300),
                action: z.enum(['add', 'remove', 'move']),
                number: z.number().int().positive(),
                toIndex: z.number().int().min(0).max(19).optional(),
            }),
        )
        .output(z.object({ entries: z.array(z.number()) })),
    reviewSla: oc
        .route({ method: 'GET', path: '/review-sla', summary: 'Open pull requests whose newest review job is older than the threshold' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), thresholdHours: z.coerce.number().int().min(1).max(720).optional() }))
        .output(
            z.object({
                thresholdHours: z.number(),
                reviews: z.array(z.object({ number: z.number(), title: z.string(), jobId: z.string(), createdAt: z.string(), ageHours: z.number(), overdue: z.boolean(), url: z.string().nullable() })),
            }),
        ),
    lifecycle: oc
        .route({ method: 'GET', path: '/work-items/lifecycle', summary: 'Read-only triage -> assigned -> job -> pull request -> merged strip for open work items' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), limit: z.coerce.number().int().min(1).max(50).default(20) }))
        .output(
            z.object({
                items: z.array(
                    z.object({
                        number: z.number(),
                        kind: z.enum(['issue', 'pull_request']),
                        title: z.string(),
                        url: z.string(),
                        stages: z.array(z.object({ id: z.enum(['triage', 'assigned', 'job', 'pull_request', 'merged']), label: z.string(), state: z.enum(['done', 'active', 'pending']) })),
                    }),
                ),
            }),
        ),
    relationshipGraph: oc
        .route({ method: 'GET', path: '/work-items/relationships', summary: 'Read-only linked issues, cross-references and parent/sub-issues of one item' })
        .input(platformInput.extend({ repositoryFullName: z.string().min(3).max(300), number: z.coerce.number().int().positive() }))
        .output(
            z
                .object({
                    repository: z.string(),
                    item: graphNodeSchema,
                    nodes: z.array(graphNodeSchema),
                    edges: z.array(z.object({ from: z.string(), to: z.string(), relation: z.enum(['parent', 'sub-issue', 'cross-reference', 'linked']), label: z.string().optional() })),
                    notes: z.array(z.string()),
                })
                .nullable(),
        ),
    replayDelivery: oc
        .route({ method: 'POST', path: '/deliveries/replay', summary: 'Re-parse one webhook delivery through the plugin (no job is started)' })
        .input(platformInput.extend({ deliveryId: z.string().trim().min(1).max(300) }))
        .output(
            z.object({
                ok: z.boolean(),
                message: z.string().nullable(),
                event: z.string().nullable(),
                action: z.string().nullable(),
                payloadSummary: z.string().nullable(),
                events: z.array(z.object({ type: z.string(), summary: z.string() })),
            }),
        ),
});

export type CodeHostContract = typeof codeHostContract;
