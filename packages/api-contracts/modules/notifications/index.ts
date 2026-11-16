import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Team notification digests: per project, what is waiting for a person (approvals) and what failed, since a cutoff.
 * In-app entries are the digest itself; an optional operator-configured webhook can receive the same payload.
 * Routes: /notifications/*
 */
export const notificationEntrySchema = z.object({
    id: z.string(),
    kind: z.enum(['approval', 'failure']),
    title: z.string(),
    detail: z.string(),
    at: z.string(),
    link: z.string(),
    jobId: z.string().nullable(),
    actor: z.string().nullable(),
});
export type NotificationEntry = z.infer<typeof notificationEntrySchema>;

export const projectDigestSchema = z.object({
    project: z.string(),
    approvals: z.array(notificationEntrySchema),
    failures: z.array(notificationEntrySchema),
    counts: z.object({ approvals: z.number().int().nonnegative(), failures: z.number().int().nonnegative() }),
});
export type ProjectDigest = z.infer<typeof projectDigestSchema>;

const filters = z.object({
    sinceHours: z.coerce.number().int().min(1).max(168).default(24),
    project: z.string().trim().max(300).optional(),
});

export const notificationsContract = oc.tag('Notifications').prefix('/notifications').router({
    digests: oc
        .route({ method: 'GET', path: '/digests', summary: 'Approval and failure digests per project since a cutoff' })
        .input(filters)
        .output(
            z.object({
                digests: z.array(projectDigestSchema),
                generatedAt: z.string(),
                totals: z.object({ approvals: z.number().int().nonnegative(), failures: z.number().int().nonnegative(), projects: z.number().int().nonnegative() }),
                webhook: z.object({ configured: z.boolean() }),
            }),
        ),
    notify: oc
        .route({ method: 'POST', path: '/notify', summary: 'Send the digests to the configured webhook (administrators)' })
        .input(filters)
        .output(z.object({ sent: z.number().int().nonnegative(), errors: z.array(z.string()) })),
});

export type NotificationsContract = typeof notificationsContract;
