import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * What the code host can tell about a repository: pull requests, commits, releases, branches and checks. Read-only, for the
 * dashboard's pickers (“latest pull request”) and for anything that needs a quick look. Routes: /insights/*
 */
const repo = { repository: z.string().trim().min(3).max(300), codePlugin: z.string().max(60).optional() };
const checksState = z.enum(['success', 'failure', 'pending', 'none']);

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
