import { oc } from '@orpc/contract';
import { z } from 'zod';
import { actionIdSchema } from '../actions';

/**
 * Event-driven automations: when something happens (a job finishes, checks complete, an issue opens or is labelled, a
 * schedule is due), match one rule, then run an action from the actions registry or a playbook.
 * Routes: /automations/*
 */
export const automationTriggerSchema = z.enum(['job.failed', 'job.succeeded', 'ci.completed', 'issue.opened', 'issue.labeled', 'schedule']);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

export const automationFiltersSchema = z.object({
    /** `<platform>:<scope>`, compared case-insensitively. */
    project: z.string().trim().max(300).nullable().default(null),
    repository: z.string().trim().max(300).nullable().default(null),
    /** Agent role (`issue_solver`, `code_reviewer`, `investigator`...). */
    role: z.string().trim().max(60).nullable().default(null),
    /** Every one of these labels must be present on the event. */
    labels: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    /** `success`, `failure`, `timed_out`... the event's conclusion, compared exactly. */
    conclusion: z.string().trim().max(40).nullable().default(null),
});
export type AutomationFilters = z.infer<typeof automationFiltersSchema>;

const variables = z.record(z.string().max(100), z.string().max(4000)).default({});

export const automationActionSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('action'), id: actionIdSchema, variables }),
    z.object({ kind: z.literal('playbook'), id: z.string().uuid(), variables }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const automationScheduleSchema = z.object({
    cron: z.string().trim().min(1).max(100),
    timezone: z.string().trim().min(1).max(64).default('UTC'),
});

export const automationCapsSchema = z.object({
    /** Runs allowed per UTC day; 0 stops it without disabling the rule. */
    perDay: z.number().int().min(0).max(100).default(20),
});

/** The definition as stored (a versioned `automation` document). */
export const automationConfigSchema = z.object({
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
    trigger: automationTriggerSchema,
    filters: automationFiltersSchema,
    action: automationActionSchema,
    variables,
    caps: automationCapsSchema,
    /** Record what would happen instead of starting anything. */
    dryRun: z.boolean().default(false),
    /** Required by the `schedule` trigger; ignored by the others. */
    schedule: automationScheduleSchema.nullable().default(null),
});
export type AutomationConfig = z.infer<typeof automationConfigSchema>;

export const automationRunStatusSchema = z.enum(['matched', 'skipped', 'ran', 'failed']);
export type AutomationRunStatus = z.infer<typeof automationRunStatusSchema>;

export const automationSubjectSchema = z.object({
    kind: z.enum(['job', 'ci', 'issue', 'schedule']),
    /** Stable id of the thing the event is about (job id, run id, issue number...). */
    id: z.string().trim().min(1).max(300),
    /** What changed: finishing state, head SHA and conclusion, delivery id, schedule slot. */
    revision: z.string().trim().min(1).max(300),
    project: z.string().trim().max(300).nullable().default(null),
    repository: z.string().trim().max(300).nullable().default(null),
    role: z.string().trim().max(60).nullable().default(null),
    labels: z.array(z.string().max(100)).max(50).default([]),
    conclusion: z.string().trim().max(40).nullable().default(null),
    url: z.string().trim().max(1000).nullable().default(null),
    title: z.string().trim().max(300).nullable().default(null),
});
export type AutomationSubject = z.infer<typeof automationSubjectSchema>;

export const automationEventSchema = z.object({
    trigger: automationTriggerSchema,
    subject: automationSubjectSchema,
});
export type AutomationEvent = z.infer<typeof automationEventSchema>;

export const automationRunSchema = z.object({
    id: z.string(),
    automationId: z.string(),
    status: automationRunStatusSchema,
    trigger: automationTriggerSchema,
    subjectId: z.string(),
    revision: z.string(),
    at: z.string(),
    message: z.string(),
    /** True for a dry run: it was not dispatched and does not count against the daily cap or dedupe. */
    dryRun: z.boolean(),
    jobId: z.string().nullable(),
    links: z.object({ job: z.string().nullable(), automation: z.string() }),
});
export type AutomationRun = z.infer<typeof automationRunSchema>;

export const automationSchema = automationConfigSchema.extend({
    id: z.string(),
    version: z.number(),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /** The most recent real run (dry runs excluded); null when it never ran. */
    lastRun: automationRunSchema.nullable(),
});
export type Automation = z.infer<typeof automationSchema>;

export const automationInputSchema = automationConfigSchema.partial().extend({
    /** A stable id; derived from the name when omitted. */
    id: z.string().trim().min(2).max(60).regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, numbers and "-"').optional(),
    name: automationConfigSchema.shape.name,
    trigger: automationConfigSchema.shape.trigger,
    action: automationConfigSchema.shape.action,
});
export type AutomationInput = z.infer<typeof automationInputSchema>;

const automationIdInput = z.object({ id: z.string().trim().min(1).max(120) });

export const automationsContract = oc.tag('Automations').prefix('/automations').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Every automation with its last run' })
        .input(z.object({}))
        .output(z.object({ automations: z.array(automationSchema) })),
    get: oc
        .route({ method: 'GET', path: '/get', summary: 'One automation' })
        .input(automationIdInput)
        .output(z.object({ automation: automationSchema })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Create an automation' })
        .input(automationInputSchema)
        .output(z.object({ automation: automationSchema })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Change an automation (each save is a new version)' })
        .input(automationInputSchema.partial().extend({ id: z.string().trim().min(1).max(120) }))
        .output(z.object({ automation: automationSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Delete an automation and its definition history' })
        .input(automationIdInput)
        .output(z.object({ removed: z.boolean() })),
    dryRun: oc
        .route({ method: 'POST', path: '/dry-run', summary: 'Evaluate one automation (against a given event, or the latest matching one) without running its action' })
        .input(automationIdInput.extend({ event: automationEventSchema.optional() }))
        .output(z.object({ run: automationRunSchema.nullable(), message: z.string() })),
    runs: oc
        .route({ method: 'GET', path: '/runs', summary: 'What automations matched, skipped, ran or failed' })
        .input(z.object({ automationId: z.string().trim().max(120).optional(), limit: z.coerce.number().int().min(1).max(200).default(30) }))
        .output(z.object({ runs: z.array(automationRunSchema) })),
});
