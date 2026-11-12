import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentRoleSchema } from '../agent-jobs/schemas';

/** What a project overlay may set. Everything is optional: a missing key inherits the repository policy. */
export const projectOverridesSchema = z.object({
    roles: z.array(agentRoleSchema).optional(),
    allowMention: z.boolean().optional(),
    allowLabel: z.boolean().optional(),
    allowAssignment: z.boolean().optional(),
    targetKinds: z.array(z.enum(['issue', 'pull_request'])).optional(),
    requireLabels: z.array(z.string().max(100)).max(50).optional(),
    blockLabels: z.array(z.string().max(100)).max(50).optional(),
    agentProvider: z.string().max(64).optional(),
    agentModel: z.string().max(120).nullable().optional(),
    publishDraftPr: z.boolean().optional(),
    createIssues: z.boolean().optional(),
    createSubAgents: z.boolean().optional(),
    maxSubAgents: z.number().int().min(0).max(50).optional(),
    followUp: z.enum(['off', 'status', 'detailed']).optional(),
    jobTimeoutSeconds: z.number().int().min(30).max(86400).optional(),
    dailyJobLimit: z.number().int().min(1).max(1000).optional(),
    monthlyJobLimit: z.number().int().min(1).max(100000).optional(),
    allowedProviders: z.array(z.string().max(64)).max(50).optional(),
    allowedModels: z.array(z.string().max(120)).max(200).optional(),
    blockedPaths: z.array(z.string().trim().max(300)).max(100).optional(),
    followReplies: z.boolean().optional(),
});

export const projectPolicySchema = z.object({
    projectId: z.string(),
    enabled: z.boolean(),
    overrides: projectOverridesSchema,
    updatedAt: z.string(),
});

export const projectViewSchema = z.object({
    id: z.string(),
    /** Platform plugin the project belongs to ('' when it is no longer listed by any platform). */
    platform: z.string(),
    platformName: z.string(),
    title: z.string(),
    owner: z.string(),
    url: z.string().nullable(),
    /** Null: the project has no overlay and inherits repository policies. */
    policy: projectPolicySchema.nullable(),
});

export const policiesContract = oc.tag('Policies').prefix('/policies').router({
    projects: oc
        .route({ method: 'GET', path: '/projects', summary: 'Projects (boards) of the code host with their policy overlays' })
        .input(z.object({}))
        .output(z.object({
            /** False when the code host has no project concept or the bot has no access to projects. */
            supported: z.boolean(),
            hint: z.string().nullable(),
            projects: z.array(projectViewSchema),
        })),
    saveProject: oc
        .route({ method: 'POST', path: '/projects/save', summary: 'Create or update the policy overlay of a project' })
        .input(z.object({ projectId: z.string().max(200), enabled: z.boolean(), overrides: projectOverridesSchema }))
        .output(z.object({ policy: projectPolicySchema })),
    removeProject: oc
        .route({ method: 'POST', path: '/projects/remove', summary: 'Remove a project overlay (it inherits repository policies again)' })
        .input(z.object({ projectId: z.string().max(200) }))
        .output(z.object({ removed: z.boolean() })),
});
