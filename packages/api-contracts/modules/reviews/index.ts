import { oc } from '@orpc/contract';
import { z } from 'zod';
import { testRunSchema } from '../environments';

/**
 * Reviews and test runs of more than one pull request: a ticket, a release, a range of commits, a list of commits.
 * Routes: /reviews/*
 */
const ref = z
    .string()
    .trim()
    .regex(/^(?!-)[A-Za-z0-9][A-Za-z0-9._/@~^+-]{0,199}$/, 'not a valid git ref')
    .refine((value) => !value.includes('..'), 'a ref cannot contain ".."');

/**
 * What a review, test or investigation is about. Nothing here is tied to one integration: a pull request link from any host the
 * platform has a plugin for, a repository (or part of it), a patch somebody pasted, a document, or just the person's own words.
 */
export const reviewTargetSchema = z.discriminatedUnion('type', [
    /** Any ticket, pull request, commit, release or compare link: the platform finds which plugin owns it. */
    z.object({ type: z.literal('url'), url: z.string().trim().url().max(1000) }),
    /** A repository as it is, or only some paths of it, at a branch, tag or commit. */
    z.object({ type: z.literal('repository'), ref: ref.optional(), paths: z.array(z.string().trim().min(1).max(300)).max(30).default([]) }),
    /** A patch to review that is not in any host (an email, a gist, a diff from CI). */
    z.object({ type: z.literal('diff'), title: z.string().trim().max(200).default(''), patch: z.string().min(1).max(200_000) }),
    /** A document to review: a design, an ADR, a runbook, a proposal. */
    z.object({ type: z.literal('text'), title: z.string().trim().max(200).default(''), body: z.string().min(1).max(60_000) }),
    /** No target at all: the instruction is the work. */
    z.object({ type: z.literal('task') }),
    z.object({ type: z.literal('ticket'), number: z.coerce.number().int().positive() }),
    z.object({ type: z.literal('pull_request'), number: z.coerce.number().int().positive() }),
    z.object({ type: z.literal('release'), tag: ref, previousTag: ref.optional() }),
    z.object({ type: z.literal('range'), base: ref, head: ref }),
    z.object({ type: z.literal('commits'), shas: z.array(z.string().trim().regex(/^[0-9a-f]{7,64}$/i, 'not a commit sha')).min(1).max(100) }),
]);
export type ReviewTargetInput = z.infer<typeof reviewTargetSchema>;

export const reviewViewSchema = z.object({
    id: z.string(),
    title: z.string(),
    role: z.string(),
    state: z.string(),
    repository: z.string(),
    target: reviewTargetSchema.nullable(),
    targetType: z.string(),
    /** `test` runs also exercised an environment. */
    environment: z.string().nullable(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
    resultSummary: z.string().nullable(),
    requestedBy: z.string().nullable(),
    testRun: testRunSchema.nullable(),
});

export const reviewsContract = oc.tag('Reviews').prefix('/reviews').router({
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Review (and optionally test) a ticket, pull request, release, range or list of commits' })
        .input(
            z
                .object({
                /** The platform the project lives on; defaults to the primary one. */
                platform: z.string().max(64).optional(),
                /** The work scope: `owner/repo` on GitHub, the project key on Jira. The code repository comes from the binding. */
                scope: z.string().trim().min(2).max(300).optional(),
                /** Without a scope: the repository to work in, `owner/name` or `<code platform>:owner/name`. */
                repository: z.string().trim().min(3).max(300).optional(),
                target: reviewTargetSchema,
                /** `review` reads and reports; `test` also exercises a running environment (HTTP and a browser); `investigate` answers a question or looks into a problem. */
                mode: z.enum(['review', 'test', 'investigate']).default('review'),
                /** Kept for older clients: same as `mode: 'test'`. */
                test: z.boolean().optional(),
                /** The person's own words about what they want: always given to the agent as the task. */
                instruction: z.string().trim().max(4000).optional(),
                /** Which environment to test, by name; empty lets the agent choose from what is registered. */
                environment: z.string().trim().max(40).optional(),
                /** What to look at first. */
                focus: z.string().trim().max(1500).optional(),
                /** Post the result on this ticket or pull request (a release or commit review has none of its own). */
                reportTo: z.coerce.number().int().positive().optional(),
            })
            .refine((value) => Boolean(value.scope || value.repository), { message: 'Give a project (scope) or a repository', path: ['scope'] }),
        )
        .output(z.object({ jobId: z.string(), created: z.boolean() })),
    list: oc
        .route({ method: 'GET', path: '/', summary: 'Recent reviews and test runs' })
        .input(z.object({ limit: z.coerce.number().int().min(1).max(100).default(40) }))
        .output(z.object({ reviews: z.array(reviewViewSchema) })),
});
