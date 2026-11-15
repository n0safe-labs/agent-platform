import { describe, expect, it } from 'vitest';
import { describeCron, minIntervalMinutes, nextRuns, parseCron, validateCron } from './cron';

const iso = (dates: Date[]) => dates.map((date) => date.toISOString());
const at = (text: string) => new Date(text);

describe('parseCron', () => {
    it('parses lists, ranges, steps and names', () => {
        const parsed = parseCron('0,30 9-17/4 1,15 JAN,mar MON-FRI');
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.cron.minutes).toEqual([0, 30]);
        expect(parsed.cron.hours).toEqual([9, 13, 17]);
        expect(parsed.cron.daysOfMonth).toEqual([1, 15]);
        expect(parsed.cron.months).toEqual([1, 3]);
        expect(parsed.cron.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
    });

    it('treats step-from-a-value as running to the end, and 7 as Sunday', () => {
        const parsed = parseCron('5/20 * * * 7');
        if (!parsed.ok) throw new Error(parsed.error);
        expect(parsed.cron.minutes).toEqual([5, 25, 45]);
        expect(parsed.cron.daysOfWeek).toEqual([0]);
    });

    it('expands aliases', () => {
        const hourly = parseCron('@hourly');
        const weekly = parseCron('@WEEKLY');
        expect(hourly.ok && hourly.cron.minutes).toEqual([0]);
        expect(weekly.ok && weekly.cron.daysOfWeek).toEqual([0]);
        expect(parseCron('@sometimes')).toMatchObject({ ok: false });
    });

    it.each([
        ['', 'empty'],
        ['* * * *', 'Expected 5 fields'],
        ['60 * * * *', 'minute “60” is out of range'],
        ['* 24 * * *', 'hour “24” is out of range'],
        ['* * 0 * *', 'day-of-month “0” is out of range'],
        ['* * * 13 *', 'month “13” is out of range'],
        ['* * * * 8', 'day-of-week “8” is out of range'],
        ['* * * FOO *', 'month “FOO” is not a valid value'],
        ['5-1 * * * *', 'minute range “5-1” goes backwards'],
        ['*/0 * * * *', 'minute step “0”'],
        ['1,,2 * * * *', 'minute has an empty item'],
        ['* * * * XYZ', 'day-of-week “XYZ”'],
    ])('rejects %j naming the field', (expression, fragment) => {
        const parsed = parseCron(expression);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) expect(parsed.error.toLowerCase()).toContain(fragment.toLowerCase());
    });
});

describe('nextRuns', () => {
    it('lists the next runs in UTC', () => {
        expect(iso(nextRuns('0 9 * * *', 'UTC', at('2024-05-01T10:00:00Z'), 3))).toEqual(['2024-05-02T09:00:00.000Z', '2024-05-03T09:00:00.000Z', '2024-05-04T09:00:00.000Z']);
    });

    it('is strictly after the given time', () => {
        expect(iso(nextRuns('0 9 * * *', 'UTC', at('2024-05-01T09:00:00Z'), 1))).toEqual(['2024-05-02T09:00:00.000Z']);
    });

    it('computes in the timezone given', () => {
        expect(iso(nextRuns('0 9 * * *', 'Asia/Tokyo', at('2024-05-01T10:00:00Z'), 1))).toEqual(['2024-05-02T00:00:00.000Z']);
        expect(iso(nextRuns('0 9 * * *', 'America/New_York', at('2024-01-10T00:00:00Z'), 1))).toEqual(['2024-01-10T14:00:00.000Z']);
    });

    it('applies steps and weekday ranges', () => {
        expect(iso(nextRuns('*/15 8 * * MON-FRI', 'UTC', at('2024-05-03T08:50:00Z'), 3))).toEqual(['2024-05-06T08:00:00.000Z', '2024-05-06T08:15:00.000Z', '2024-05-06T08:30:00.000Z']);
    });

    it('uses OR when both day-of-month and day-of-week are restricted', () => {
        // The 15th OR any Monday.
        const runs = iso(nextRuns('0 0 15 * MON', 'UTC', at('2024-05-01T00:00:00Z'), 4));
        expect(runs).toEqual(['2024-05-06T00:00:00.000Z', '2024-05-13T00:00:00.000Z', '2024-05-15T00:00:00.000Z', '2024-05-20T00:00:00.000Z']);
    });

    it('uses AND semantics when one of them is a star', () => {
        const runs = iso(nextRuns('0 0 15 * *', 'UTC', at('2024-05-01T00:00:00Z'), 2));
        expect(runs).toEqual(['2024-05-15T00:00:00.000Z', '2024-06-15T00:00:00.000Z']);
    });

    it('finds 29 February', () => {
        expect(iso(nextRuns('0 0 29 2 *', 'UTC', at('2025-01-01T00:00:00Z'), 1))).toEqual(['2028-02-29T00:00:00.000Z']);
    });

    it('returns nothing for a cron or timezone that is invalid', () => {
        expect(nextRuns('nope', 'UTC', new Date(), 3)).toEqual([]);
        expect(nextRuns('0 0 * * *', 'Mars/Base', new Date(), 3)).toEqual([]);
        expect(nextRuns('0 0 31 2 *', 'UTC', new Date(), 1)).toEqual([]);
    });

    describe('daylight saving', () => {
        it('skips a time that does not exist (New York, spring forward)', () => {
            // 2024-03-10 02:30 never happens in New York.
            expect(iso(nextRuns('30 2 * * *', 'America/New_York', at('2024-03-09T12:00:00Z'), 2))).toEqual(['2024-03-11T06:30:00.000Z', '2024-03-12T06:30:00.000Z']);
        });

        it('runs a repeated time once (New York, fall back)', () => {
            // 2024-11-03 01:30 happens at 05:30Z (EDT) and 06:30Z (EST): only the first counts.
            expect(iso(nextRuns('30 1 * * *', 'America/New_York', at('2024-11-02T12:00:00Z'), 2))).toEqual(['2024-11-03T05:30:00.000Z', '2024-11-04T06:30:00.000Z']);
        });

        it('skips a time that does not exist (Paris, spring forward)', () => {
            expect(iso(nextRuns('30 2 * * *', 'Europe/Paris', at('2024-03-30T12:00:00Z'), 2))).toEqual(['2024-04-01T00:30:00.000Z', '2024-04-02T00:30:00.000Z']);
        });

        it('runs a repeated time once (Paris, fall back)', () => {
            expect(iso(nextRuns('30 2 * * *', 'Europe/Paris', at('2024-10-26T12:00:00Z'), 2))).toEqual(['2024-10-27T00:30:00.000Z', '2024-10-28T01:30:00.000Z']);
        });

        it('keeps the wall-clock hour across the change', () => {
            expect(iso(nextRuns('0 9 * * *', 'Europe/Paris', at('2024-03-29T12:00:00Z'), 3))).toEqual(['2024-03-30T08:00:00.000Z', '2024-03-31T07:00:00.000Z', '2024-04-01T07:00:00.000Z']);
        });
    });
});

describe('minimum interval', () => {
    it('measures the gap', () => {
        expect(minIntervalMinutes('*/5 * * * *')).toBe(5);
        expect(minIntervalMinutes('0,2 * * * *')).toBe(2);
        expect(minIntervalMinutes('0 * * * *')).toBe(60);
    });

    it('rejects schedules more frequent than every 5 minutes', () => {
        expect(validateCron('* * * * *')).toMatchObject({ valid: false });
        expect(validateCron('*/4 * * * *')).toMatchObject({ valid: false, error: expect.stringContaining('minimum is every 5 minutes') });
        expect(validateCron('0,3 * * * *').valid).toBe(false);
    });

    it('accepts every 5 minutes and slower', () => {
        expect(validateCron('*/5 * * * *')).toEqual({ valid: true, error: null });
        expect(validateCron('0 9 * * 1-5', 'Europe/Paris')).toEqual({ valid: true, error: null });
        expect(validateCron('@daily')).toEqual({ valid: true, error: null });
    });

    it('reports syntax, timezone and never-runs problems', () => {
        expect(validateCron('61 * * * *')).toMatchObject({ valid: false, error: expect.stringContaining('minute') });
        expect(validateCron('0 0 * * *', 'Nowhere/Land')).toMatchObject({ valid: false, error: expect.stringContaining('timezone') });
        expect(validateCron('0 0 31 2 *')).toMatchObject({ valid: false, error: expect.stringContaining('never runs') });
    });
});

describe('describeCron', () => {
    it.each([
        ['0 9 * * 1-5', 'Every weekday at 09:00'],
        ['30 2 * * *', 'Every day at 02:30'],
        ['0 0 * * 0', 'Every Sunday at 00:00'],
        ['@weekly', 'Every Sunday at 00:00'],
        ['0 9 * * MON', 'Every Monday at 09:00'],
        ['0 9 * * 1,3,5', 'Every Monday, Wednesday and Friday at 09:00'],
        ['0 10 * * 6,0', 'Every weekend day at 10:00'],
        ['0 8 1 * *', 'Every month on day 1 at 08:00'],
        ['0 8 1,15 * *', 'Every month on days 1 and 15 at 08:00'],
        ['0 8 * 3 *', 'Every day in March at 08:00'],
        ['0 9,17 * * *', 'Every day at 09:00 and 17:00'],
        ['0 * * * *', 'Every hour'],
        ['@hourly', 'Every hour'],
        ['15 * * * *', 'Every hour at minute 15'],
        ['*/10 * * * *', 'Every 10 minutes'],
        ['* * * * *', 'Every minute'],
        ['0 */6 * * *', 'Every 6 hours'],
        ['0 0 1 * MON', 'On day 1 of the month or every Monday at 00:00'],
    ])('%s -> %s', (expression, sentence) => {
        expect(describeCron(expression)).toBe(sentence);
    });

    it('says something for an invalid or unusual one', () => {
        expect(describeCron('nope')).toBe('Invalid schedule');
        expect(describeCron('0 0-23/2 * * *')).toContain('Every 2 hours');
        expect(describeCron('0,20,40 1-10 * * *')).toContain('Custom schedule');
    });
});
