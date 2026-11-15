import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * What the code host can tell about a repository: pull requests, commits, releases, branches and checks. Read-only, for the
 * dashboard's pickers (“latest pull request”) and for anything that needs a quick look. Routes: /insights/*
 */
const repo = { repository: z.string().trim().min(3).max(300), codePlugin: z.string().max(60).optional() };
const checksState = z.enum(['success', 'failure', 'pending', 'none']);

export const searchHitSchema = z.object({
    id: z.string(),
    kind: z.enum(['job', 'workflow', 'note']),
    title: z.string(),
    snippet: z.string(),
    link: z.string(),
    updatedAt: z.string().nullable(),
});

export const searchGroupSchema = z.object({
    items: z.array(searchHitSchema),
    total: z.number().int().nonnegative(),
});

export const searchOutputSchema = z.object({
    query: z.string(),
    groups: z.object({ jobs: searchGroupSchema, workflows: searchGroupSchema, notes: searchGroupSchema }),
    total: z.number().int().nonnegative(),
});

export const activityKindSchema = z.enum(['failed-job', 'workflow', 'approval', 'schedule']);

export const activityNotificationSchema = z.object({
    id: z.string(),
    kind: activityKindSchema,
    title: z.string(),
    detail: z.string(),
    link: z.string(),
    /** ISO time the thing happened (or was due). */
    at: z.string(),
    /** Whole seconds between `at` and the answer; never negative. */
    ageSeconds: z.number().int().nonnegative(),
});

export const activityOutputSchema = z.object({
    notifications: z.array(activityNotificationSchema),
    counts: z.object({ 'failed-job': z.number().int(), workflow: z.number().int(), approval: z.number().int(), schedule: z.number().int() }),
    total: z.number().int().nonnegative(),
});

export const pullRequestSummarySchema = z.object({
    number: z.number(),
    title: z.string(),
    author: z.string(),
    state: z.enum(['open', 'closed', 'merged']),
    draft: z.boolean(),
    updatedAt: z.string(),
    url: z.string(),
    headRef: z.string(),
    baseRef: z.string(),
    checks: checksState.nullable(),
    labels: z.array(z.string()),
});

export const insightsContract = oc.tag('Insights').prefix('/insights').router({
    search: oc
        .route({ method: 'GET', path: '/search', summary: 'Search jobs, workflows and knowledge notes by title or text' })
        .input(z.object({ query: z.string().trim().min(2).max(120), limit: z.coerce.number().int().min(1).max(20).default(5) }))
        .output(searchOutputSchema),
    activity: oc
        .route({ method: 'GET', path: '/activity', summary: 'What needs attention: failed jobs, stuck workflows, approvals and overdue schedules' })
        .input(z.object({ limit: z.coerce.number().int().min(1).max(100).default(40) }))
        .output(activityOutputSchema),
    pullRequests: oc
        .route({ method: 'GET', path: '/pull-requests', summary: 'Pull requests of a repository, newest first' })
        .input(z.object({ ...repo, state: z.enum(['open', 'closed', 'all']).default('open'), limit: z.coerce.number().int().min(1).max(50).default(15), author: z.string().max(100).optional(), query: z.string().max(200).optional() }))
        .output(z.object({ items: z.array(pullRequestSummarySchema), error: z.string().nullable() })),
    commits: oc
        .route({ method: 'GET', path: '/commits', summary: 'Recent commits of a repository' })
        .input(z.object({ ...repo, ref: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(50).default(20), since: z.string().max(40).optional(), path: z.string().max(300).optional() }))
        .output(z.object({ items: z.array(z.object({ sha: z.string(), message: z.string(), author: z.string(), date: z.string(), url: z.string() })), error: z.string().nullable() })),
    releases: oc
        .route({ method: 'GET', path: '/releases', summary: 'Releases of a repository, newest first' })
        .input(z.object({ ...repo, limit: z.coerce.number().int().min(1).max(50).default(15) }))
        .output(z.object({ items: z.array(z.object({ tag: z.string(), name: z.string(), date: z.string(), prerelease: z.boolean(), url: z.string() })), error: z.string().nullable() })),
    branches: oc
        .route({ method: 'GET', path: '/branches', summary: 'Branches of a repository' })
        .input(z.object({ ...repo, query: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }))
        .output(z.object({ items: z.array(z.string()), error: z.string().nullable() })),
    checks: oc
        .route({ method: 'GET', path: '/checks', summary: 'The checks on a commit, branch or tag' })
        .input(z.object({ ...repo, ref: z.string().trim().min(1).max(200) }))
        .output(z.object({ state: checksState, items: z.array(z.object({ name: z.string(), status: z.enum(['success', 'failure', 'pending', 'skipped']), url: z.string().nullable(), summary: z.string().nullable() })), error: z.string().nullable() })),
});
