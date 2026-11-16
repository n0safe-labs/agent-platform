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
    /** Native tools this board may use (empty = any). The deny list also refuses MCP servers by name. */
    allowedTools: z.array(z.string().trim().regex(/^[a-z][a-z0-9_]*$/, 'not a tool name')).max(64).optional(),
    blockedTools: z.array(z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, 'not a tool or server name')).max(64).optional(),
    /** Outbound hostnames this board may reach (empty = inherit the project's web settings). */
    allowedWebHosts: z.array(z.string().trim().toLowerCase().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'not a hostname')).max(50).optional(),
    /** Capability kinds this board may ask for (empty = any). */
    allowedCapabilities: z.array(z.string().max(32)).max(20).optional(),
});

/** The narrowing an overlay can add about tools, the web and capabilities. */
export interface PolicyRestrictions {
    allowedTools?: string[];
    blockedTools?: string[];
    allowedWebHosts?: string[];
    allowedCapabilities?: string[];
}

export interface PolicyConflict {
    field: 'allowedTools' | 'blockedTools' | 'allowedWebHosts' | 'allowedCapabilities';
    value: string;
    message: string;
}

/**
 * Contradictions and impossibilities in an overlay, before it is saved. Pure: callers pass the tool names and capability
 * kinds they know, so a stored value is never taken on faith.
 */
export function policyConflicts(
    restrictions: PolicyRestrictions,
    known: { tools: readonly string[]; capabilities: readonly string[] },
): PolicyConflict[] {
    const out: PolicyConflict[] = [];
    const allowed = restrictions.allowedTools ?? [];
    const blocked = restrictions.blockedTools ?? [];
    for (const tool of allowed) {
        if (blocked.includes(tool)) out.push({ field: 'allowedTools', value: tool, message: `“${tool}” is both allowed and blocked` });
        else if (known.tools.length && !known.tools.includes(tool)) out.push({ field: 'allowedTools', value: tool, message: `“${tool}” is not a tool the platform offers` });
    }
    for (const tool of blocked) {
        // A deny list may also name an MCP server; only native-looking names can be checked against the catalogue.
        const nativeLooking = /^[a-z][a-z0-9_]*$/.test(tool);
        if (!allowed.includes(tool) && nativeLooking && known.tools.length && !known.tools.includes(tool)) out.push({ field: 'blockedTools', value: tool, message: `“${tool}” is not a tool the platform offers` });
    }
    for (const host of restrictions.allowedWebHosts ?? []) {
        if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host.trim().toLowerCase())) {
            out.push({ field: 'allowedWebHosts', value: host, message: `“${host}” is not a hostname` });
        }
    }
    for (const kind of restrictions.allowedCapabilities ?? []) {
        if (known.capabilities.length && !known.capabilities.includes(kind)) out.push({ field: 'allowedCapabilities', value: kind, message: `“${kind}” is not a capability the platform supports` });
    }
    return out;
}

export const projectPolicySchema = z.object({
    projectId: z.string(),
    enabled: z.boolean(),
    overrides: projectOverridesSchema,
    updatedAt: z.string(),
});

/** A hypothetical job for the policy dry-run. Omitted fields use the policy's own choice. */
export const simulationJobSchema = z.object({
    kind: z.enum(['issue', 'pull_request']).default('issue'),
    labels: z.array(z.string().max(100)).max(50).default([]),
    trigger: z.enum(['mention', 'label', 'assignment', 'manual', 'other']).default('manual'),
    role: agentRoleSchema.optional(),
    provider: z.string().max(64).optional(),
    model: z.string().max(120).nullable().optional(),
    paths: z.array(z.string().max(300)).max(100).default([]),
    tools: z.array(z.string().max(120)).max(100).default([]),
    webHosts: z.array(z.string().max(253)).max(100).default([]),
    capabilities: z.array(z.string().max(32)).max(20).default([]),
    dailyUsed: z.number().int().min(0).max(1_000_000).default(0),
    monthlyUsed: z.number().int().min(0).max(1_000_000).default(0),
    budgetBlocked: z.boolean().default(false),
    /** The answer a tool-level approval policy would give for this job's tools. */
    approval: z.enum(['none', 'before', 'after']).default('none'),
});

export const simulationCheckSchema = z.object({
    rule: z.string(),
    ok: z.boolean(),
    decision: z.enum(['allow', 'deny', 'needs-approval']),
    reason: z.string(),
});

export const policySimulationSchema = z.object({
    decision: z.enum(['allow', 'deny', 'needs-approval']),
    rule: z.string().nullable(),
    reason: z.string(),
    checks: z.array(simulationCheckSchema),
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
    simulate: oc
        .route({ method: 'POST', path: '/simulate', summary: 'Dry-run a job shape against the policy; nothing is started or written' })
        .input(z.object({
            /** Platform plugin id and work scope of the repository policy. Omitted means the built-in defaults. */
            source: z.string().max(64).optional(),
            scope: z.string().max(300).optional(),
            /** Board overlays to apply. Omitted means every stored overlay (the strictest case); [] means none. */
            projectIds: z.array(z.string().max(200)).max(50).optional(),
            job: simulationJobSchema,
        }))
        .output(policySimulationSchema),
});
