import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Notifications: per-user preferences (documents, no migration), a persisted in-app inbox, external delivery through a
 * webhook or an e-mail notifier, and daily/weekly digests. Team digests stay as they were and gain reviews and schedules.
 * Routes: /notifications/*
 */
export const notificationKindSchema = z.enum(['approval', 'failure', 'review', 'schedule', 'mention', 'digest']);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

export const notificationEntrySchema = z.object({
    id: z.string(),
    kind: notificationKindSchema,
    title: z.string(),
    detail: z.string(),
    at: z.string(),
    link: z.string(),
    jobId: z.string().nullable(),
    actor: z.string().nullable(),
});
export type NotificationEntry = z.infer<typeof notificationEntrySchema>;

export const inboxItemSchema = notificationEntrySchema.extend({
    project: z.string(),
    /** ISO time this person read it; null while unread. */
    readAt: z.string().nullable(),
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

export const projectDigestSchema = z.object({
    project: z.string(),
    approvals: z.array(notificationEntrySchema),
    failures: z.array(notificationEntrySchema),
    reviews: z.array(notificationEntrySchema),
    schedules: z.array(notificationEntrySchema),
    counts: z.object({
        approvals: z.number().int().nonnegative(),
        failures: z.number().int().nonnegative(),
        reviews: z.number().int().nonnegative(),
        schedules: z.number().int().nonnegative(),
    }),
});
export type ProjectDigest = z.infer<typeof projectDigestSchema>;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const notificationPreferencesSchema = z.object({
    events: z.object({
        approvals: z.boolean(),
        jobFailed: z.boolean(),
        reviewDone: z.boolean(),
        mentions: z.boolean(),
    }),
    channels: z.object({ inApp: z.boolean(), email: z.boolean(), webhook: z.boolean() }),
    quietHours: z.object({
        enabled: z.boolean(),
        /** Local wall-clock time, 24 h, HH:MM. The window may wrap midnight. */
        start: z.string().regex(HHMM, 'Use HH:MM'),
        end: z.string().regex(HHMM, 'Use HH:MM'),
        /** IANA name such as Europe/Paris; UTC is always valid. */
        timezone: z.string().trim().min(1).max(80),
    }),
    digest: z.object({
        enabled: z.boolean(),
        frequency: z.enum(['daily', 'weekly']),
        /** Hour in UTC the digest goes out. A weekly digest goes out on Monday. */
        hourUtc: z.number().int().min(0).max(23),
    }),
});
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

export const channelStateSchema = z.object({
    available: z.boolean(),
    reason: z.string().nullable(),
    /** The notifier plugin that carries e-mail, when one is enabled. */
    notifier: z.string().nullable().optional(),
});
export type ChannelState = z.infer<typeof channelStateSchema>;

export const digestSectionSchema = z.object({
    kind: z.enum(['approval', 'failure', 'review', 'schedule']),
    label: z.string(),
    entries: z.array(notificationEntrySchema.extend({ project: z.string() })),
});
export type DigestSection = z.infer<typeof digestSectionSchema>;

export const digestContentSchema = z.object({
    title: z.string(),
    /** Ready to post as-is (Slack, e-mail body, dashboard preview). Already redacted. */
    text: z.string(),
    generatedAt: z.string(),
    windowHours: z.number().int().positive(),
    counts: z.object({
        approvals: z.number().int().nonnegative(),
        failures: z.number().int().nonnegative(),
        reviews: z.number().int().nonnegative(),
        schedules: z.number().int().nonnegative(),
    }),
    sections: z.array(digestSectionSchema),
});
export type DigestContent = z.infer<typeof digestContentSchema>;

const projectFilters = z.object({
    sinceHours: z.coerce.number().int().min(1).max(168).default(24),
    project: z.string().trim().max(300).optional(),
});

const inboxFilters = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    kind: notificationKindSchema.optional(),
    /** Query strings carry "true"/"false": parse them instead of trusting Boolean("false"). */
    unreadOnly: z
        .union([z.boolean(), z.enum(['true', 'false'])])
        .default(false)
        .transform((value) => value === true || value === 'true'),
});

export const notificationsContract = oc.tag('Notifications').prefix('/notifications').router({
    digests: oc
        .route({ method: 'GET', path: '/digests', summary: 'Approval, failure, review and schedule digests per project since a cutoff' })
        .input(projectFilters)
        .output(
            z.object({
                digests: z.array(projectDigestSchema),
                generatedAt: z.string(),
                totals: z.object({
                    approvals: z.number().int().nonnegative(),
                    failures: z.number().int().nonnegative(),
                    reviews: z.number().int().nonnegative(),
                    schedules: z.number().int().nonnegative(),
                    projects: z.number().int().nonnegative(),
                }),
                webhook: z.object({ configured: z.boolean() }),
            }),
        ),
    notify: oc
        .route({ method: 'POST', path: '/notify', summary: 'Send the digests to the configured webhook (administrators)' })
        .input(projectFilters)
        .output(z.object({ sent: z.number().int().nonnegative(), errors: z.array(z.string()) })),

    preferences: oc
        .route({ method: 'GET', path: '/preferences', summary: 'This person’s notification preferences' })
        .input(z.object({}))
        .output(z.object({ preferences: notificationPreferencesSchema, email: channelStateSchema, webhook: channelStateSchema })),
    savePreferences: oc
        .route({ method: 'PUT', path: '/preferences', summary: 'Save this person’s notification preferences' })
        .input(notificationPreferencesSchema)
        .output(z.object({ preferences: notificationPreferencesSchema })),

    inbox: oc
        .route({ method: 'GET', path: '/inbox', summary: 'Persisted in-app notifications for this person' })
        .input(inboxFilters)
        .output(
            z.object({
                items: z.array(inboxItemSchema),
                unread: z.number().int().nonnegative(),
                total: z.number().int().nonnegative(),
                collectedAt: z.string(),
            }),
        ),
    badge: oc
        .route({ method: 'GET', path: '/badge', summary: 'Unread count for the Activity badge' })
        .input(z.object({}))
        .output(z.object({ unread: z.number().int().nonnegative() })),
    markRead: oc
        .route({ method: 'POST', path: '/inbox/read', summary: 'Mark inbox entries read' })
        .input(z.object({ ids: z.array(z.string().min(1).max(300)).min(1).max(200) }))
        .output(z.object({ unread: z.number().int().nonnegative(), updated: z.number().int().nonnegative() })),
    markAllRead: oc
        .route({ method: 'POST', path: '/inbox/read-all', summary: 'Mark every inbox entry read' })
        .input(z.object({}))
        .output(z.object({ unread: z.number().int().nonnegative(), updated: z.number().int().nonnegative() })),

    channels: oc
        .route({ method: 'GET', path: '/channels', summary: 'Which delivery channels are configured right now' })
        .input(z.object({}))
        .output(z.object({ inApp: channelStateSchema, email: channelStateSchema, webhook: channelStateSchema })),

    digestPreview: oc
        .route({ method: 'GET', path: '/digest/preview', summary: 'What this person’s next digest would say' })
        .input(z.object({}))
        .output(z.object({ content: digestContentSchema })),
    sendDigest: oc
        .route({ method: 'POST', path: '/digest/send', summary: 'Deliver this person’s digest now' })
        .input(z.object({ /** Ignore quiet hours. */ force: z.boolean().default(false) }))
        .output(
            z.object({
                content: digestContentSchema,
                delivered: z.array(z.string()),
                skipped: z.array(z.object({ channel: z.string(), reason: z.string() })),
                deferred: z.boolean(),
            }),
        ),
});

export type NotificationsContract = typeof notificationsContract;
