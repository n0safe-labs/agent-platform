import { describe, expect, it } from 'vitest';
import {
    DEFAULT_PREFERENCES,
    digestDue,
    digestWindowHours,
    inQuietHours,
    localMinutes,
    mentionTargets,
    minutesOfDay,
    normalizePreferences,
    validTimezone,
    wantsEvent,
} from './notifications.preferences';

const at = (iso: string) => new Date(iso);

describe('notification preference defaults', () => {
    it('starts with every event and the in-app channel on, e-mail and webhook off, no quiet hours and no digest', () => {
        expect(DEFAULT_PREFERENCES).toEqual({
            events: { approvals: true, jobFailed: true, reviewDone: true, mentions: true },
            channels: { inApp: true, email: false, webhook: false },
            quietHours: { enabled: false, start: '22:00', end: '07:00', timezone: 'UTC' },
            digest: { enabled: false, frequency: 'daily', hourUtc: 8 },
        });
        expect(normalizePreferences(undefined)).toEqual(DEFAULT_PREFERENCES);
        expect(normalizePreferences({})).toEqual(DEFAULT_PREFERENCES);
    });

    it('keeps known fields, drops garbage and repairs an unknown time zone', () => {
        const cleaned = normalizePreferences({
            events: { jobFailed: false, approvals: 'yes' },
            channels: { email: true },
            quietHours: { enabled: true, start: '25:00', end: '06:30', timezone: 'Mars/Olympus' },
            digest: { enabled: true, frequency: 'hourly', hourUtc: 30 },
        });
        expect(cleaned.events).toEqual({ ...DEFAULT_PREFERENCES.events, jobFailed: false });
        expect(cleaned.channels).toEqual({ ...DEFAULT_PREFERENCES.channels, email: true });
        expect(cleaned.quietHours).toEqual({ enabled: true, start: '22:00', end: '06:30', timezone: 'UTC' });
        expect(cleaned.digest).toEqual({ enabled: true, frequency: 'daily', hourUtc: 8 });
    });

    it('matches event kinds to their switches', () => {
        const preferences = normalizePreferences({ events: { approvals: true, jobFailed: false, reviewDone: true, mentions: false } });
        expect(wantsEvent(preferences, 'approval')).toBe(true);
        expect(wantsEvent(preferences, 'failure')).toBe(false);
        expect(wantsEvent(preferences, 'review')).toBe(true);
        expect(wantsEvent(preferences, 'mention')).toBe(false);
        expect(wantsEvent(preferences, 'digest')).toBe(false);
    });

    it('accepts real time zones only', () => {
        expect(validTimezone('UTC')).toBe(true);
        expect(validTimezone('Europe/Paris')).toBe(true);
        expect(validTimezone('Nowhere/Nothing')).toBe(false);
    });
});

describe('quiet hours', () => {
    const quiet = (start: string, end: string, enabled = true, timezone = 'UTC') => ({ enabled, start, end, timezone });

    it('reads HH:MM and converts to minutes', () => {
        expect(minutesOfDay('00:00')).toBe(0);
        expect(minutesOfDay('07:45')).toBe(465);
        expect(minutesOfDay('24:00')).toBeNull();
        expect(minutesOfDay('9:00')).toBeNull();
    });

    it('covers a window that wraps midnight', () => {
        expect(inQuietHours(quiet('22:00', '07:00'), at('2026-06-01T23:00:00.000Z'))).toBe(true);
        expect(inQuietHours(quiet('22:00', '07:00'), at('2026-06-02T06:59:00.000Z'))).toBe(true);
        expect(inQuietHours(quiet('22:00', '07:00'), at('2026-06-02T07:00:00.000Z'))).toBe(false);
        expect(inQuietHours(quiet('22:00', '07:00'), at('2026-06-02T12:00:00.000Z'))).toBe(false);
    });

    it('covers a window inside one day and the whole day when both ends match', () => {
        expect(inQuietHours(quiet('09:00', '17:00'), at('2026-06-01T12:00:00.000Z'))).toBe(true);
        expect(inQuietHours(quiet('09:00', '17:00'), at('2026-06-01T08:59:00.000Z'))).toBe(false);
        expect(inQuietHours(quiet('00:00', '00:00'), at('2026-06-01T04:00:00.000Z'))).toBe(true);
    });

    it('does nothing while off and reads the wall clock of the chosen zone', () => {
        expect(inQuietHours(quiet('22:00', '07:00', false), at('2026-06-01T23:00:00.000Z'))).toBe(false);
        // 20:30 UTC is 22:30 in Paris (summer time).
        expect(localMinutes(at('2026-06-01T20:30:00.000Z'), 'Europe/Paris')).toBe(22 * 60 + 30);
        expect(inQuietHours(quiet('22:00', '23:00', true, 'Europe/Paris'), at('2026-06-01T20:30:00.000Z'))).toBe(true);
        expect(inQuietHours(quiet('22:00', '23:00', true, 'Europe/Paris'), at('2026-06-01T21:30:00.000Z'))).toBe(false);
    });
});

describe('digest timing', () => {
    const enabled = normalizePreferences({ digest: { enabled: true, frequency: 'daily', hourUtc: 8 } });

    it('is due at the chosen UTC hour, once per day', () => {
        expect(digestDue(enabled, null, at('2026-06-01T08:00:00.000Z'))).toBe(true);
        expect(digestDue(enabled, null, at('2026-06-01T09:00:00.000Z'))).toBe(false);
        expect(digestDue(enabled, at('2026-06-01T06:00:00.000Z'), at('2026-06-01T08:00:00.000Z'))).toBe(false);
        expect(digestDue(enabled, at('2026-05-31T11:00:00.000Z'), at('2026-06-01T08:00:00.000Z'))).toBe(true);
        expect(digestDue(enabled, at('2026-06-01T09:00:00.000Z'), at('2026-06-01T08:00:00.000Z'))).toBe(false);
    });

    it('waits for Monday when weekly and gives a 7 day window', () => {
        const weekly = normalizePreferences({ digest: { enabled: true, frequency: 'weekly', hourUtc: 8 } });
        expect(digestWindowHours('weekly')).toBe(168);
        expect(digestWindowHours('daily')).toBe(24);
        expect(digestDue(weekly, null, at('2026-06-01T08:00:00.000Z'))).toBe(true); // Monday
        expect(digestDue(weekly, null, at('2026-06-02T08:00:00.000Z'))).toBe(false); // Tuesday
        expect(digestDue(weekly, at('2026-05-30T08:00:00.000Z'), at('2026-06-01T08:00:00.000Z'))).toBe(false);
        expect(digestDue(weekly, at('2026-05-25T08:00:00.000Z'), at('2026-06-01T08:00:00.000Z'))).toBe(true);
    });

    it('never sends while digest is off', () => {
        expect(digestDue(DEFAULT_PREFERENCES, null, at('2026-06-01T08:00:00.000Z'))).toBe(false);
    });
});

describe('mention targets', () => {
    it('only matches the actor, with or without @ and in any case', () => {
        expect(mentionTargets({ actor: 'Alice' }, 'alice')).toBe(true);
        expect(mentionTargets({ actor: '@alice' }, '@alice')).toBe(true);
        expect(mentionTargets({ actor: 'bob' }, 'alice')).toBe(false);
        expect(mentionTargets({ actor: null }, 'alice')).toBe(false);
        expect(mentionTargets({ actor: null }, 'alice', ['@Alice'])).toBe(true);
    });
});
