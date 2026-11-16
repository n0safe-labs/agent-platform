import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Delivery: fixing what a security alert found, deciding whether a release may go, testing a pull request on its own
 * preview, proving a rollback works, and changing several repositories at once. Nothing here deploys anything by itself:
 * work becomes ordinary agent jobs, and the reports say what was observed. Routes: /delivery/*
 */
const repository = z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]{1,200}$/, 'write owner/name')
    .max(220);

export const alertSourceSchema = z.enum(['dependabot', 'code_scanning', 'secret_scanning']);
export const alertSeveritySchema = z.enum(['critical', 'high', 'medium', 'low', 'unknown']);

const alertSchema = z.object({
    source: alertSourceSchema,
    number: z.coerce.number().int().positive(),
    title: z.string().trim().min(1).max(300),
    severity: alertSeveritySchema.default('unknown'),
    /** The alert's page on the host. */
    url: z.string().trim().max(1000).optional(),
    /** What is affected: a package and version, a rule and path, a secret and location. */
    description: z.string().trim().max(4000).default(''),
    /** Fixed version, rule id, remediation hint... */
    remediation: z.string().trim().max(2000).default(''),
    advisory: z.string().trim().max(200).optional(),
    path: z.string().trim().max(500).optional(),
});

export const securityFixSchema = z.object({
    id: z.string(),
    repository,
    alertSource: alertSourceSchema,
    alertNumber: z.number(),
    title: z.string(),
    severity: alertSeveritySchema,
    url: z.string().nullable(),
    jobId: z.string().nullable(),
    checklist: z.array(z.object({ item: z.string(), done: z.boolean() })),
    createdAt: z.string(),
});

/** An alert as the caller has it; without one the server reads it from the code host. */
export const securityFixInput = z.object({
    repository,
    alertSource: alertSourceSchema,
    alertNumber: z.coerce.number().int().positive(),
    alert: alertSchema.partial().optional(),
    /** Do not create a job; return what would be created (dedupe and checklist included). */
    preview: z.boolean().default(false),
});

export const readinessCheckSchema = z.object({
    id: z.enum(['evaluations', 'checks', 'approvals', 'incidents', 'preview']),
    label: z.string(),
    status: z.enum(['pass', 'block', 'skip']),
    detail: z.string(),
    evidence: z.string().nullable(),
});

export const readinessReportSchema = z.object({
    id: z.string(),
    repository,
    ref: z.string().nullable(),
    pullRequest: z.number().nullable(),
    verdict: z.enum(['pass', 'block']),
    checks: z.array(readinessCheckSchema),
    createdAt: z.string(),
});

export const readinessEvaluateInput = z.object({
    repository,
    ref: z.string().trim().max(200).optional(),
    pullRequest: z.coerce.number().int().positive().optional(),
    /** Eval scope (project) and suite whose latest run gates the release. */
    scope: z.string().trim().max(200).optional(),
    suiteKey: z.string().trim().max(120).optional(),
    minEvalScore: z.coerce.number().min(0).max(1).default(0.8),
    /** Check-run names that must succeed; empty means every reported check must pass. */
    requiredChecks: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
    minApprovals: z.coerce.number().int().min(0).max(20).default(1),
    /** Open incidents the caller knows about (from paging, status pages...). Any open one blocks. */
    incidents: z
        .array(
            z.object({
                id: z.string().trim().min(1).max(120),
                title: z.string().trim().min(1).max(300),
                severity: z.enum(['critical', 'major', 'minor', 'maintenance']).default('major'),
                url: z.string().trim().max(1000).optional(),
                startedAt: z.string().trim().max(60).optional(),
            }),
        )
        .max(20)
        .default([]),
});

export const previewSchema = z.object({
    id: z.string(),
    repository,
    pullRequest: z.number(),
    ref: z.string().nullable(),
    jobId: z.string().nullable(),
    url: z.string(),
    environmentId: z.string().nullable(),
    health: z.enum(['unknown', 'healthy', 'unreachable', 'unsafe']),
    healthDetail: z.string(),
    checkedAt: z.string().nullable(),
    createdAt: z.string(),
});

export const previewAttachInput = z.object({
    repository,
    pullRequest: z.coerce.number().int().positive(),
    /** The preview URL. Without one it is read from the pull request's latest deployment. */
    url: z.string().trim().url().max(1000).optional(),
    /** Attach it to this job; it is registered as an environment for the job's scopes either way. */
    jobId: z.string().uuid().optional(),
    /** Read the latest `preview` deployment status instead of taking a URL. */
    resolve: z.boolean().default(false),
});

export const previewCheckInput = z.object({ id: z.string() });

export const rollbackStepSchema = z.object({
    order: z.number(),
    name: z.string(),
    detail: z.string(),
    /** What proves the step worked. */
    assertion: z.string(),
});

export const rollbackAssertionSchema = z.object({
    name: z.string(),
    status: z.enum(['pass', 'fail', 'skipped']),
    detail: z.string().default(''),
    evidence: z.string().max(2000).optional(),
});

export const rollbackPlanSchema = z.object({
    id: z.string(),
    repository,
    environment: z.string().nullable(),
    baseRef: z.string().nullable(),
    fromVersion: z.string().nullable(),
    toVersion: z.string().nullable(),
    jobId: z.string().nullable(),
    steps: z.array(rollbackStepSchema),
    verdict: z.enum(['pending', 'pass', 'block']),
    assertions: z.array(rollbackAssertionSchema),
    createdAt: z.string(),
});

export const rollbackPlanInput = z.object({
    repository,
    /** Where the rehearsal runs. Without one the answer is a plan only, with no job. */
    environment: z.string().trim().max(120).optional(),
    baseRef: z.string().trim().max(200).optional(),
    /** The version being rolled back from and the version rolled back to. */
    fromVersion: z.string().trim().max(120).optional(),
    toVersion: z.string().trim().max(120).optional(),
});

export const rollbackReportInput = z.object({
    id: z.string(),
    assertions: z.array(rollbackAssertionSchema).min(1).max(30),
});

const changesetRepo = z.object({
    repository,
    /** Instruction for this repository's edits. */
    instruction: z.string().trim().min(1).max(4000),
    baseRef: z.string().trim().max(200).optional(),
    /** Repositories that must publish before this one. */
    dependsOn: z.array(repository).max(20).default([]),
});

export const changesetRepoStateSchema = z.object({
    repository,
    dependsOn: z.array(z.string()),
    order: z.number(),
    status: z.enum(['pending', 'published', 'failed', 'skipped', 'blocked']),
    pullRequestUrl: z.string().nullable(),
    error: z.string().nullable(),
});

export const changesetSchema = z.object({
    id: z.string(),
    title: z.string(),
    jobId: z.string().nullable(),
    state: z.enum(['proposed', 'partial', 'published', 'failed']),
    repositories: z.array(changesetRepoStateSchema),
    createdAt: z.string(),
});

export const changesetProposeInput = z.object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(4000),
    repositories: z.array(changesetRepo).min(2).max(10),
});

export const changesetPublishInput = z.object({
    id: z.string(),
    repository,
    status: z.enum(['published', 'failed', 'skipped']),
    pullRequestUrl: z.string().trim().max(1000).optional(),
    error: z.string().trim().max(2000).optional(),
});

export const deliveryContract = oc.tag('Delivery').prefix('/delivery').router({
    listSecurityFixes: oc.route({ method: 'GET', path: '/security-fix', summary: 'Fixes started from Dependabot or code-scanning alerts' }).input(z.object({})).output(z.object({ fixes: z.array(securityFixSchema) })),
    createSecurityFix: oc
        .route({ method: 'POST', path: '/security-fix', summary: 'Start one fix job per alert (deduplicated)' })
        .input(securityFixInput)
        .output(z.object({ fix: securityFixSchema, created: z.boolean() })),
    listReadiness: oc
        .route({ method: 'GET', path: '/readiness', summary: 'Latest release-readiness reports' })
        .input(z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }))
        .output(z.object({ reports: z.array(readinessReportSchema) })),
    evaluateReadiness: oc
        .route({ method: 'POST', path: '/readiness', summary: 'Combine eval scores, checks, approvals and incidents into pass or block' })
        .input(readinessEvaluateInput)
        .output(z.object({ report: readinessReportSchema })),
    listPreviews: oc
        .route({ method: 'GET', path: '/preview', summary: 'Pull request previews attached to jobs' })
        .input(z.object({ repository: repository.optional() }))
        .output(z.object({ previews: z.array(previewSchema) })),
    attachPreview: oc
        .route({ method: 'POST', path: '/preview', summary: 'Resolve or attach a pull request preview URL and register it as an environment' })
        .input(previewAttachInput)
        .output(z.object({ preview: previewSchema })),
    checkPreview: oc.route({ method: 'POST', path: '/preview/check', summary: 'Probe an attached preview and report its health' }).input(previewCheckInput).output(z.object({ preview: previewSchema })),
    listRollbacks: oc.route({ method: 'GET', path: '/rollback', summary: 'Rollback rehearsal plans and reports' }).input(z.object({})).output(z.object({ plans: z.array(rollbackPlanSchema) })),
    planRollback: oc
        .route({ method: 'POST', path: '/rollback', summary: 'Plan a staging rollback rehearsal (and start it when an environment is given)' })
        .input(rollbackPlanInput)
        .output(z.object({ plan: rollbackPlanSchema })),
    reportRollback: oc
        .route({ method: 'POST', path: '/rollback/report', summary: 'Record what the rehearsal asserted' })
        .input(rollbackReportInput)
        .output(z.object({ plan: rollbackPlanSchema })),
    listChangesets: oc.route({ method: 'GET', path: '/changesets', summary: 'Multi-repository changesets and their per-repository publication' }).input(z.object({})).output(z.object({ changesets: z.array(changesetSchema) })),
    proposeChangeset: oc
        .route({ method: 'POST', path: '/changesets', summary: 'Propose one changeset across several repositories, dependency-ordered' })
        .input(changesetProposeInput)
        .output(z.object({ changeset: changesetSchema })),
    publishChangeset: oc
        .route({ method: 'POST', path: '/changesets/publish', summary: 'Record one repository’s pull request, failure or skip' })
        .input(changesetPublishInput)
        .output(z.object({ changeset: changesetSchema })),
});
