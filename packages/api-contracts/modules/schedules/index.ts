import { oc } from '@orpc/contract';
import { z } from 'zod';
import { reviewTargetSchema } from '../reviews';

/**
 * Scheduled, recurring reviews, tests and investigations (and playbook runs): a cron schedule that starts the same work again
 * and again. Routes: /schedules/*
 */
export const scheduleModeSchema = z.enum(['review', 'test', 'investigate']);
export const scheduleOverlapSchema = z.enum(['skip', 'allow']);
export const scheduleRunStatusSchema = z.enum(['started', 'skipped', 'failed']);

export const scheduleSchema = z.object({
    id: z.string(),
    name: z.string(),
    /** `<platform>:<project>`. */
    scope: z.string().nullable(),
    repository: z.string().nullable(),
    cron: z.string(),
    /** The schedule in words: "Every weekday at 09:00". */
    cronText: z.string(),
    timezone: z.string(),
    mode: scheduleModeSchema,
    target: reviewTargetSchema,
    instruction: z.string().nullable(),
    environment: z.string().nullable(),
    playbookId: z.string().nullable(),
    variables: z.record(z.string(), z.string()),
    enabled: z.boolean(),
    overlap: scheduleOverlapSchema,
    nextRunAt: z.string().nullable(),
    lastRunAt: z.string().nullable(),
    lastJobId: z.string().nullable(),
    lastStatus: scheduleRunStatusSchema.nullable(),
    runCount: z.number(),
    createdBy: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
});

export const scheduleRunSchema = z.object({
    id: z.string(),
    scheduleId: z.string(),
    jobId: z.string().nullable(),
    at: z.string(),
    status: scheduleRunStatusSchema,
    message: z.string(),
});

export const scheduleInputSchema = z.object({
    name: z.string().trim().min(1).max(120),
    scope: z.string().trim().min(2).max(300).nullish(),
    repository: z.string().trim().min(3).max(300).nullish(),
    cron: z.string().trim().min(1).max(100),
    timezone: z.string().trim().min(1).max(64).default('UTC'),
    mode: scheduleModeSchema.default('review'),
    target: reviewTargetSchema,
    instruction: z.string().trim().max(4000).nullish(),
    environment: z.string().trim().max(40).nullish(),
    playbookId: z.string().uuid().nullish(),
    variables: z.record(z.string().max(100), z.string().max(2000)).default({}),
    enabled: z.boolean().default(true),
    overlap: scheduleOverlapSchema.default('skip'),
});
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;

export const schedulePreviewSchema = z.object({
    valid: z.boolean(),
    error: z.string().nullable(),
    description: z.string(),
    /** The next five run times, ISO. */
    next: z.array(z.string()),
});

export const schedulesContract = oc.tag('Schedules').prefix('/schedules').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Every schedule, with its next run, last result and the cron in words' })
        .input(z.object({}))
        .output(z.object({ schedules: z.array(scheduleSchema) })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Create a recurring review, test or investigation' })
        .input(scheduleInputSchema)
        .output(z.object({ schedule: scheduleSchema })),
    duplicate: oc
        .route({ method: 'POST', path: '/duplicate', summary: 'Copy a schedule, paused, with the same settings and a “copy” name' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ schedule: scheduleSchema })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Change a schedule (changing the cron or timezone recomputes the next run)' })
        .input(scheduleInputSchema.partial().extend({ id: z.string() }))
        .output(z.object({ schedule: scheduleSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Delete a schedule and its history' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    runNow: oc
        .route({ method: 'POST', path: '/run-now', summary: 'Run a schedule now, without moving its next run' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ status: scheduleRunStatusSchema, jobId: z.string().nullable(), message: z.string() })),
    runs: oc
        .route({ method: 'GET', path: '/runs', summary: 'What a schedule did each time it was due' })
        .input(z.object({ scheduleId: z.string(), limit: z.coerce.number().int().min(1).max(200).default(30) }))
        .output(z.object({ runs: z.array(scheduleRunSchema) })),
    preview: oc
        .route({ method: 'POST', path: '/preview', summary: 'Check a cron expression and show its next five runs' })
        .input(z.object({ cron: z.string().max(100), timezone: z.string().max(64).default('UTC') }))
        .output(schedulePreviewSchema),
});
