import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentRepositoryConfigSchema, agentRuntimeCapabilitiesSchema, agentRuntimeHealthSchema, agentRoleSchema } from './schemas';

export const agentRuntimeHealthContract = oc
    .route({
        method: 'GET',
        path: '/runtime/health',
        summary: 'Inspect the worker runtime and AHP provider readiness',
    })
    .input(z.object({}))
    .output(agentRuntimeHealthSchema);

export const agentRuntimeCapabilitiesContract = oc
    .route({
        method: 'GET',
        path: '/runtime/capabilities',
        summary: 'What the configured runtime can really do (missing features are false)',
    })
    .input(z.object({}))
    .output(agentRuntimeCapabilitiesSchema);

export const agentPricingContract = oc
    .route({
        method: 'GET',
        path: '/pricing',
        summary: 'Per-model token prices the operator configured (for cost estimates)',
    })
    .input(z.object({}))
    .output(z.object({ currency: z.string(), prices: z.array(z.object({ model: z.string(), inputPerMillion: z.number(), outputPerMillion: z.number() })) }));

export const agentRepositoryConfigListContract = oc
    .route({
        method: 'GET',
        path: '/repositories/list',
        summary: 'List configured agent repositories',
    })
    .input(z.object({}))
    .output(z.object({ repositories: z.array(agentRepositoryConfigSchema) }));

export const agentRepositoryConfigUpsertInput = z.object({
    /** Platform the scope belongs to; defaults to the primary platform. */
    sourcePlugin: z.string().max(64).optional(),
    /** The work scope: a repository (`owner/name`) or a project key. */
    repositoryFullName: z.string().min(2),
    enabled: z.boolean().optional(),
    baseBranch: z.string().max(255).optional(),
    triggerLabel: z.string().max(100).optional(),
    triggerOnIssueOpened: z.boolean().optional(),
    commentCommand: z.string().max(100).optional(),
    allowedActors: z.array(z.string()).optional(),
    /** Handles (e.g. "@my-agent") that trigger a job when mentioned. */
    mentionHandles: z.array(z.string()).optional(),
    /** Enabled roles for this repository. */
    roles: z.array(agentRoleSchema).optional(),
    /** Repositories jobs may read/write (empty = this repository only). */
    scopeRepositories: z.array(z.string()).optional(),
    /** Which GitHub App installation to act through. */
    useInstallationId: z.coerce.number().int().positive().optional(),
    autoReviewPullRequests: z.boolean().optional(),
    /** Label that routes an issue to the triage role (default "agent-review"). */
    reviewLabel: z.string().trim().max(100).nullable().optional(),
    createIssues: z.boolean().optional(),
    createSubAgents: z.boolean().optional(),
    maxSubAgents: z.coerce.number().int().min(0).max(50).optional(),
    agentProvider: z.string().max(64).optional(),
    agentImage: z.string().max(255).optional(),
    networkName: z.string().max(120).optional(),
    workerCpus: z.string().max(16).optional(),
    workerMemoryMb: z.coerce.number().int().min(256).max(65536).optional(),
    workerPidsLimit: z.coerce.number().int().min(64).max(8192).optional(),
    jobTimeoutSeconds: z.coerce.number().int().min(30).max(86400).optional(),
    maxConcurrentJobs: z.coerce.number().int().min(1).max(50).optional(),
    publishDraftPr: z.boolean().optional(),
    agentModel: z.string().max(120).nullable().optional(),
    allowMention: z.boolean().optional(),
    allowLabel: z.boolean().optional(),
    allowAssignment: z.boolean().optional(),
    targetKinds: z.array(z.enum(['issue', 'pull_request'])).optional(),
    requireLabels: z.array(z.string().max(100)).max(50).optional(),
    blockLabels: z.array(z.string().max(100)).max(50).optional(),
    followUp: z.enum(['off', 'status', 'detailed']).optional(),
    dailyJobLimit: z.coerce.number().int().min(0).max(1000).optional(),
    monthlyJobLimit: z.coerce.number().int().min(0).max(100000).optional(),
    allowedProviders: z.array(z.string().max(64)).max(50).optional(),
    allowedModels: z.array(z.string().max(120)).max(200).optional(),
    allowedPaths: z.array(z.string().trim().max(300)).max(100).optional(),
    blockedPaths: z.array(z.string().trim().max(300)).max(100).optional(),
    followReplies: z.boolean().optional(),
    instructions: z.string().max(20000).optional(),
    harness: z.string().max(64).nullable().optional(),
    /** Versioned Studio harness document key. */
    harnessDocument: z.string().trim().max(120).nullable().optional(),
    /** Pin the harness document version; null = current. */
    harnessDocumentVersion: z.coerce.number().int().min(1).nullable().optional(),
    allowAccessRequests: z.boolean().optional(),
    autonomy: z.enum(['interactive', 'autonomous']).optional(),
    maxSteps: z.coerce.number().int().min(5).max(500).optional(),
    toolPreset: z.enum(['full', 'no-shell', 'read-only']).optional(),
    effort: z.enum(['auto', 'quick', 'standard', 'thorough']).optional(),
    /** Project MCP settings; omit to keep every globally enabled server, send {} to use none. */
    mcpServers: z
        .record(
            z.string().max(40),
            z.object({
                enabled: z.boolean().optional(),
                headers: z.record(z.string().max(120), z.string().max(2000)).optional(),
            }),
        )
        .optional(),
});

export const agentRepositoryConfigUpsertContract = oc
    .route({
        method: 'POST',
        path: '/repositories/upsert',
        summary: 'Create or update an agent repository configuration',
    })
    .input(agentRepositoryConfigUpsertInput)
    .output(z.object({ repository: agentRepositoryConfigSchema }));
