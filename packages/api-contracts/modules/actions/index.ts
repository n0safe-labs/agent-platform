import { oc } from '@orpc/contract';
import { z } from 'zod';
import { knowledgeFreshnessSchema } from '../knowledge';
import { scheduleSchema } from '../schedules';

/**
 * What a person (or an agent, scope-locked to its own job) can do with a project right now: the contextual action
 * registry, its health snapshot, and the monthly learning schedule.
 * Routes: /actions/*
 */
export const actionIdSchema = z.enum([
    'onboard_project',
    'learn_repository',
    'refresh_knowledge',
    'knowledge_freshness',
    'security_review',
    'run_tests',
    'triage_issues',
    'investigate_failure',
    'retry_failed_jobs',
    'review_pull_request',
]);
export type ActionId = z.infer<typeof actionIdSchema>;

export const actionAvailabilitySchema = z.enum(['available', 'unavailable']);

export const actionViewSchema = z.object({
    id: actionIdSchema,
    label: z.string(),
    description: z.string(),
    /** Starting this would change project knowledge or retry work: an agent needs a person's approval. */
    requiresApproval: z.boolean(),
    availability: actionAvailabilitySchema,
    /** Why it is unavailable; null when it is available. */
    why: z.string().nullable(),
});
export type ActionView = z.infer<typeof actionViewSchema>;

export const actionsListInput = z.object({
    /** `<platform>:<scope>`; may be omitted when `job` names the project. */
    project: z.string().trim().max(300).optional(),
    /** Narrow to this repository; it must be the project's code repository. */
    repository: z.string().trim().max(300).optional(),
    job: z.string().uuid().optional(),
});

export const actionsListOutput = z.object({
    project: z.string(),
    repository: z.string().nullable(),
    actions: z.array(actionViewSchema),
    /** How far the learned repository profile is from HEAD (also offered as a `knowledge_freshness` action when stale). */
    knowledgeFreshness: knowledgeFreshnessSchema.nullable().optional(),
});

export const actionsRunInput = z.object({
    action: actionIdSchema,
    project: z.string().trim().max(300).optional(),
    repository: z.string().trim().max(300).optional(),
    job: z.string().uuid().optional(),
    variables: z.record(z.string().max(100), z.string().max(4000)).default({}),
});

export const actionsRunOutput = z.object({
    action: actionIdSchema,
    /** The job started (the first one, when an action starts several). */
    jobId: z.string().nullable(),
    /** Every job started: retry_failed_jobs can start more than one. */
    jobIds: z.array(z.string()),
    /** False when an identical run already existed. Null when the action started no job. */
    created: z.boolean().nullable(),
    /** What onboarding will do, in order. */
    plan: z.array(z.string()).optional(),
    /** Where to follow it: dashboard routes, relative. */
    links: z.object({ job: z.string().nullable(), schedule: z.string().nullable() }).optional(),
    /** The paused monthly refresh schedule onboarding created (or reused). */
    schedule: scheduleSchema.nullable().optional(),
});
export type ActionResult = z.infer<typeof actionsRunOutput>;

export const projectHealthInput = z.object({
    project: z.string().trim().min(3).max(300),
});

export const projectHealthSchema = z.object({
    project: z.string(),
    repository: z.string().nullable(),
    checkedAt: z.string(),
    lastJob: z
        .object({
            id: z.string(),
            state: z.string(),
            title: z.string().nullable(),
            at: z.string(),
        })
        .nullable(),
    /** SUCCEEDED / (SUCCEEDED + FAILED + TIMED_OUT) over the last 30 days; null when nothing finished. */
    successRate30d: z.number().nullable(),
    /** Finished jobs behind that rate. */
    jobs30d: z.number(),
    /** Queued or running now. */
    activeJobs: z.number(),
    pendingApprovals: z.number(),
    overdueSchedules: z.number(),
    notesPages: z.number(),
    memories: z.object({ project: z.number(), repository: z.number(), total: z.number() }),
    /** Whether the repository profile is behind HEAD; null when it cannot be compared. */
    knowledgeFreshness: knowledgeFreshnessSchema.nullable().optional(),
});
export type ProjectHealth = z.infer<typeof projectHealthSchema>;

export const monthlyScheduleInput = z.object({
    project: z.string().trim().min(3).max(300),
    repository: z.string().trim().max(300).optional(),
});

export const monthlyScheduleOutput = z.object({
    /** Paused by default; a reused schedule keeps its state. */
    schedule: scheduleSchema,
    created: z.boolean(),
});

export const actionsContract = oc.tag('Actions').prefix('/actions').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'The actions this project can run now, with why some are unavailable' })
        .input(actionsListInput)
        .output(actionsListOutput),
    run: oc
        .route({ method: 'POST', path: '/run', summary: 'Run one contextual action for a project (or for one of its jobs)' })
        .input(actionsRunInput)
        .output(actionsRunOutput),
    health: oc
        .route({ method: 'GET', path: '/health', summary: "A project's health: last run, 30-day success rate, queues, approvals, overdue schedules, notes and memories" })
        .input(projectHealthInput)
        .output(projectHealthSchema),
    monthlySchedule: oc
        .route({ method: 'POST', path: '/monthly-schedule', summary: 'Create (or reuse) a paused monthly onboarding schedule for a repository' })
        .input(monthlyScheduleInput)
        .output(monthlyScheduleOutput),
});
