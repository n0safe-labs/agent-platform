import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * How long each kind of platform data is kept, what a cleanup would remove, and running it (dry by default). Policies are
 * stored with the rest of the settings, so this needs no migration. Routes: /retention/*
 */
export const retentionKindSchema = z.enum(['job_events', 'finished_jobs', 'artifacts', 'audit', 'notifications']);
export type RetentionKind = z.infer<typeof retentionKindSchema>;

export const retentionPolicySchema = z.object({
    kind: retentionKindSchema,
    label: z.string(),
    description: z.string(),
    /** Rows/files older than this many days are eligible. */
    days: z.number().int(),
    /** The newest N rows of this kind are never removed, whatever their age. */
    minKeep: z.number().int(),
    defaultDays: z.number().int(),
    defaultMinKeep: z.number().int(),
    minDays: z.number().int(),
    maxDays: z.number().int(),
    maxMinKeep: z.number().int(),
    /** A hard floor the cleanup never goes below for this kind (audit keeps longer than configured). */
    floorDays: z.number().int(),
    updatedBy: z.string().nullable(),
    updatedAt: z.string().nullable(),
});
export type RetentionPolicyView = z.infer<typeof retentionPolicySchema>;

/** Exact row counts; bytes are only measured for file artifacts. */
export const retentionUsageSchema = z.object({
    kind: retentionKindSchema,
    label: z.string(),
    total: z.number().int(),
    eligible: z.number().int(),
    protectedByMinKeep: z.number().int(),
    deletable: z.number().int(),
    /** Measured bytes for artifacts; null when the kind has no meaningful byte count. */
    bytes: z.number().int().nullable(),
    note: z.string().nullable(),
});
export type RetentionUsage = z.infer<typeof retentionUsageSchema>;

export const retentionKindResultSchema = z.object({
    kind: retentionKindSchema,
    label: z.string(),
    deleted: z.number().int(),
    eligible: z.number().int(),
    protectedByMinKeep: z.number().int(),
    bytesFreed: z.number().int().nullable(),
    /** Why this kind did nothing, or failed; null when it ran. */
    note: z.string().nullable(),
});
export type RetentionKindResult = z.infer<typeof retentionKindResultSchema>;

export const retentionRunSchema = z.object({
    dryRun: z.boolean(),
    startedAt: z.string(),
    finishedAt: z.string(),
    batchSize: z.number().int(),
    kinds: z.array(retentionKindResultSchema),
    totals: z.object({ deleted: z.number().int(), eligible: z.number().int(), bytesFreed: z.number().int() }),
    /** One line for the audit log and the panel. */
    summary: z.string(),
});
export type RetentionRun = z.infer<typeof retentionRunSchema>;

export const retentionOverviewSchema = z.object({
    policies: z.array(retentionPolicySchema),
    usage: z.array(retentionUsageSchema),
    batchSize: z.number().int(),
    /** The last real (non-dry) cleanup, read back from its audit entry. */
    lastRun: retentionRunSchema.nullable(),
    estimatedAt: z.string(),
});
export type RetentionOverview = z.infer<typeof retentionOverviewSchema>;

export const retentionContract = oc.tag('Retention').prefix('/retention').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Policies, exact usage counts and the last cleanup' })
        .input(z.object({}))
        .output(retentionOverviewSchema),
    setPolicy: oc
        .route({ method: 'POST', path: '/policy', summary: 'Change how long one kind is kept (administrators)' })
        .input(
            z.object({
                kind: retentionKindSchema,
                days: z.number().int(),
                minKeep: z.number().int(),
            }),
        )
        .output(z.object({ policy: retentionPolicySchema })),
    cleanup: oc
        .route({
            method: 'POST',
            path: '/cleanup',
            summary: 'Delete what is past its retention (dry run unless `dryRun` is false)',
        })
        .input(
            z.object({
                /** Defaults to true: a cleanup only reports what it would remove until asked otherwise. */
                dryRun: z.boolean().default(true),
                /** Narrow to some kinds; omitted = all of them. */
                kinds: z.array(retentionKindSchema).optional(),
            }),
        )
        .output(z.object({ result: retentionRunSchema })),
});
