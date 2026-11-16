import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * What an agent can ask for to finish its work, beyond repositories (those have their own flow): more web hosts, more steps or
 * time, a credential an operator made requestable, an MCP tool server, a bigger worker, or a person's approval before a risky
 * action, or before using a sensitive platform tool (`action`: open a ticket, write to the team's knowledge...). A person (or a rule the operator set) decides; an approval lasts for the job, a week, or the project.
 * Routes: /capabilities/*
 */
export const CAPABILITY_KINDS = ['web_host', 'budget', 'secret', 'tool', 'approval', 'resources', 'action'] as const;
export const capabilityKindSchema = z.enum(CAPABILITY_KINDS);
export type CapabilityKind = z.infer<typeof capabilityKindSchema>;

export const MAX_CAPABILITY_REQUESTS_PER_RUN = 4;
export const CAPABILITY_LIMITS = { maxSteps: 200, maxMinutes: 120, maxMemoryMb: 8192, maxCpus: 4, maxHosts: 8 } as const;

/** What the agent asked for, per kind. Kept as one loose object so the dashboard can show any of them. */
export const capabilityPayloadSchema = z.object({
    hosts: z.array(z.string()).optional(),
    steps: z.number().optional(),
    minutes: z.number().optional(),
    name: z.string().optional(),
    server: z.string().optional(),
    action: z.string().optional(),
    risk: z.string().optional(),
    memoryMb: z.number().optional(),
    cpus: z.number().optional(),
    /** `action`: the platform tool the agent wants to use (`ticket_create`) and what it is aimed at (`github:acme/app`, `global`). */
    tool: z.string().optional(),
    target: z.string().optional(),
});

export const capabilityRequestSchema = z.object({
    id: z.string(),
    jobId: z.string(),
    /** A short human label of the job (`PROJ-12 Fix login`). */
    jobTitle: z.string(),
    scope: z.string(),
    kind: capabilityKindSchema,
    payload: capabilityPayloadSchema,
    reason: z.string(),
    status: z.enum(['pending', 'approved', 'denied']),
    /** `rule` when an operator rule approved it on the spot. */
    decidedBy: z.string().nullable(),
    duration: z.enum(['job', 'week', 'project']).nullable(),
    note: z.string(),
    createdAt: z.string(),
    decidedAt: z.string().nullable(),
});

export const capabilityGrantSchema = z.object({
    id: z.string(),
    scope: z.string(),
    /** The job it was given to, or null for the whole project. */
    jobId: z.string().nullable(),
    kind: capabilityKindSchema,
    payload: capabilityPayloadSchema,
    grantedBy: z.string(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
});

export const capabilityCatalogSchema = z.object({
    /** Names of credentials the operator made requestable (never their values). */
    secrets: z.array(z.string()),
    /** MCP servers an agent may ask to use. */
    tools: z.array(z.string()),
    webMode: z.enum(['off', 'allowlist', 'public']),
    autoApprove: z.array(capabilityKindSchema),
});

export const approvalSlaPolicySchema = z.object({
    dueMinutes: z.number(),
    /** Pending requests at or past this age are escalated. */
    escalateMinutes: z.number(),
    escalationTarget: z.string().nullable().optional(),
});

export const approvalSlaEntrySchema = z.object({
    id: z.string(),
    jobId: z.string().nullable(),
    jobTitle: z.string().nullable(),
    kind: z.string(),
    scope: z.string(),
    status: z.string(),
    createdAt: z.string(),
    ageMinutes: z.number(),
    state: z.enum(['ok', 'due-soon', 'breached', 'decided']),
    escalated: z.boolean(),
    assignee: z.string().nullable(),
    escalationTarget: z.string().nullable(),
    reason: z.string(),
});

export const approvalSlaReportSchema = z.object({
    policy: approvalSlaPolicySchema,
    entries: z.array(approvalSlaEntrySchema),
    escalated: z.array(approvalSlaEntrySchema),
});

export const capabilitiesContract = oc.tag('Capabilities').prefix('/capabilities').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Requests from agents, active grants, and what can be requested' })
        .input(z.object({}))
        .output(z.object({ requests: z.array(capabilityRequestSchema), grants: z.array(capabilityGrantSchema), catalog: capabilityCatalogSchema })),
    decide: oc
        .route({ method: 'POST', path: '/decide', summary: 'Approve or deny a request; the job continues' })
        .input(z.object({ id: z.string(), approve: z.boolean(), duration: z.enum(['job', 'week', 'project']).default('job'), note: z.string().trim().max(500).default('') }))
        .output(z.object({ request: capabilityRequestSchema })),
    revoke: oc
        .route({ method: 'POST', path: '/revoke', summary: 'Withdraw a grant' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ revoked: z.boolean() })),
    exportGrants: oc
        .route({ method: 'GET', path: '/export', summary: 'Every grant (active, expired, revoked) as CSV' })
        .input(z.object({}))
        .output(z.object({ filename: z.string(), csv: z.string() })),
    sla: oc
        .route({ method: 'GET', path: '/sla', summary: 'Pending requests aged against the approval SLA' })
        .input(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }))
        .output(approvalSlaReportSchema),
    exportSla: oc
        .route({ method: 'GET', path: '/sla/export', summary: 'Approval SLA audit trail as CSV' })
        .input(z.object({}))
        .output(z.object({ filename: z.string(), csv: z.string() })),
});
