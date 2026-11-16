import type { NotificationEntry, NotificationKind, NotificationPreferences } from '@agent-platform/api-contracts/modules/notifications';

/**
 * Notification preferences are pure data. This file is the single place the defaults, normalisation, quiet hours and
 * digest timing are decided, so the UI, the store and the scheduler cannot disagree.
 */

export const DEFAULT_PREFERENCES: NotificationPreferences = {
    events: { approvals: true, jobFailed: true, reviewDone: true, mentions: true },
    channels: { inApp: true, email: false, webhook: false },
    quietHours: { enabled: false, start: '22:00', end: '07:00', timezone: 'UTC' },
    digest: { enabled: false, frequency: 'daily', hourUtc: 8 },
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const trueish = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
const text = (value: unknown, fallback: string): string => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export function validTimezone(timeZone: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone });
        return true;
    } catch {
        return false;
    }
}

/** Stored documents are untrusted (older versions, hand edits): merge them over the defaults and drop what does not parse. */
export function normalizePreferences(raw: unknown): NotificationPreferences {
    const root = record(raw);
    const events = record(root.events);
    const channels = record(root.channels);
    const quiet = record(root.quietHours);
    const digest = record(root.digest);
    const timezone = text(quiet.timezone, DEFAULT_PREFERENCES.quietHours.timezone);
    const hour = typeof digest.hourUtc === 'number' && Number.isInteger(digest.hourUtc) ? digest.hourUtc : DEFAULT_PREFERENCES.digest.hourUtc;
    return {
        events: {
            approvals: trueish(events.approvals, DEFAULT_PREFERENCES.events.approvals),
            jobFailed: trueish(events.jobFailed, DEFAULT_PREFERENCES.events.jobFailed),
            reviewDone: trueish(events.reviewDone, DEFAULT_PREFERENCES.events.reviewDone),
            mentions: trueish(events.mentions, DEFAULT_PREFERENCES.events.mentions),
        },
        channels: {
            inApp: trueish(channels.inApp, DEFAULT_PREFERENCES.channels.inApp),
            email: trueish(channels.email, DEFAULT_PREFERENCES.channels.email),
            webhook: trueish(channels.webhook, DEFAULT_PREFERENCES.channels.webhook),
        },
        quietHours: {
            enabled: trueish(quiet.enabled, DEFAULT_PREFERENCES.quietHours.enabled),
            start: typeof quiet.start === 'string' && HHMM.test(quiet.start) ? quiet.start : DEFAULT_PREFERENCES.quietHours.start,
            end: typeof quiet.end === 'string' && HHMM.test(quiet.end) ? quiet.end : DEFAULT_PREFERENCES.quietHours.end,
            timezone: validTimezone(timezone) ? timezone : DEFAULT_PREFERENCES.quietHours.timezone,
        },
        digest: {
            enabled: trueish(digest.enabled, DEFAULT_PREFERENCES.digest.enabled),
            frequency: digest.frequency === 'weekly' ? 'weekly' : 'daily',
            hourUtc: hour >= 0 && hour <= 23 ? hour : DEFAULT_PREFERENCES.digest.hourUtc,
        },
    };
}

/** Minutes since local midnight, or null when the text is not HH:MM. */
export function minutesOfDay(value: string): number | null {
    const match = HHMM.exec(value);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
}

/** Minutes since midnight in `timeZone`; UTC when the zone is unknown. */
export function localMinutes(at: Date, timeZone: string): number {
    const zone = validTimezone(timeZone) ? timeZone : 'UTC';
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(at);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
    const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
    return (hour % 24) * 60 + minute;
}

/**
 * Whether `at` falls inside the quiet window. A window whose start equals its end covers the whole day; one that wraps
 * midnight (22:00 -> 07:00) covers both sides.
 */
export function inQuietHours(quiet: NotificationPreferences['quietHours'], at: Date): boolean {
    if (!quiet.enabled) return false;
    const start = minutesOfDay(quiet.start);
    const end = minutesOfDay(quiet.end);
    if (start === null || end === null) return false;
    if (start === end) return true;
    const local = localMinutes(at, quiet.timezone);
    return start > end ? local >= start || local < end : local >= start && local < end;
}

/** Which event kinds a person asked to hear about. */
export function wantsEvent(preferences: NotificationPreferences, kind: NotificationKind): boolean {
    switch (kind) {
        case 'approval':
            return preferences.events.approvals;
        case 'failure':
            return preferences.events.jobFailed;
        case 'review':
            return preferences.events.reviewDone;
        case 'mention':
            return preferences.events.mentions;
        default:
            return false;
    }
}

/** A mention is only for the person named; every other kind is team-wide. */
export function mentionTargets(entry: Pick<NotificationEntry, 'actor'>, login: string, handles: readonly string[] = []): boolean {
    const wanted = login.replace(/^@/, '').toLowerCase();
    const actor = (entry.actor ?? '').replace(/^@/, '').toLowerCase();
    if (actor === wanted) return true;
    return handles.some((handle) => handle.replace(/^@/, '').toLowerCase() === wanted);
}

export const digestWindowHours = (frequency: NotificationPreferences['digest']['frequency']): number => (frequency === 'weekly' ? 24 * 7 : 24);

/** Daily at `hourUtc`; weekly on Monday. `lastAt` keeps a restart from sending twice. */
export function digestDue(preferences: NotificationPreferences, lastAt: Date | null, now: Date): boolean {
    if (!preferences.digest.enabled) return false;
    if (now.getUTCHours() !== preferences.digest.hourUtc) return false;
    if (preferences.digest.frequency === 'weekly' && now.getUTCDay() !== 1) return false;
    if (!lastAt) return true;
    const gap = now.getTime() - lastAt.getTime();
    if (gap < 0) return false;
    return gap >= (preferences.digest.frequency === 'weekly' ? 6 * 86_400_000 : 20 * 3_600_000);
}
