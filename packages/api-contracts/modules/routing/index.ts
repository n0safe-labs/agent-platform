import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * AI routing: which provider (and model) serves which work. An ordered list; the first rule whose matchers all fit
 * decides, and a repository policy's own provider is the fallback. Empty matchers mean "any".
 * Routes: /routing/*
 */
const roleSchema = z.enum(['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator']);
const kindSchema = z.enum(['issue', 'pull_request']);

export const routingRuleInput = z.object({
    name: z.string().trim().max(80).default(''),
    enabled: z.boolean().default(true),
    sourcePlugin: z.string().max(64).nullable().default(null),
    /** Glob over the work scope: `acme/*`, `PROJ`. */
    scopePattern: z.string().trim().max(200).nullable().default(null),
    codePlugin: z.string().max(64).nullable().default(null),
    /** Glob over the code repository. */
    repositoryPattern: z.string().trim().max(200).nullable().default(null),
    roles: z.array(roleSchema).max(3).default([]),
    kinds: z.array(kindSchema).max(2).default([]),
    labels: z.array(z.string().trim().max(100)).max(20).default([]),
    agentProvider: z.string().min(1).max(64),
    agentModel: z.string().max(120).nullable().default(null),
});

export const routingRuleSchema = routingRuleInput.extend({
    id: z.string(),
    position: z.number(),
    /** Plain-language summary of what it matches. */
    summary: z.string(),
});

export const routingContract = oc.tag('Routing').prefix('/routing').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'AI routing rules, in the order they are checked' })
        .input(z.object({}))
        .output(z.object({ rules: z.array(routingRuleSchema) })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Add a rule (it is checked last)' })
        .input(routingRuleInput)
        .output(z.object({ rule: routingRuleSchema })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Change a rule' })
        .input(routingRuleInput.extend({ id: z.string() }))
        .output(z.object({ rule: routingRuleSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Delete a rule' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    reorder: oc
        .route({ method: 'POST', path: '/reorder', summary: 'Set the order rules are checked in' })
        .input(z.object({ ids: z.array(z.string()).max(500) }))
        .output(z.object({ rules: z.array(routingRuleSchema) })),
    test: oc
        .route({ method: 'POST', path: '/test', summary: 'Which provider would serve this work?' })
        .input(
            z.object({
                sourcePlugin: z.string().max(64),
                scope: z.string().max(200),
                role: roleSchema.optional(),
                kind: kindSchema.default('issue'),
                labels: z.array(z.string().max(100)).max(20).default([]),
            }),
        )
        .output(
            z.object({
                /** Where the work would be applied (null: no code repository bound). */
                codeTarget: z.object({ plugin: z.string(), repository: z.string() }).nullable(),
                rule: z.object({ id: z.string(), name: z.string(), summary: z.string() }).nullable(),
                provider: z.string(),
                model: z.string().nullable(),
                /** Why that provider cannot be used, if it cannot. */
                problem: z.string().nullable(),
            }),
        ),
});

export type RoutingContract = typeof routingContract;
