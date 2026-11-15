/**
 * Five-field cron (minute hour day-of-month month day-of-week), dependency-free.
 *
 * Supports lists (`1,15`), ranges (`1-5`), steps (star-slash-10, `0-30/5`, `5/15`), month and weekday names (`JAN`, `MON`) and the
 * `@hourly @daily @weekly @monthly @yearly` aliases. When both day-of-month and day-of-week are restricted a day matches if
 * EITHER does (the classic cron rule). Times are computed in an IANA timezone: a wall-clock time that does not exist (the spring
 * DST gap) is skipped, and one that happens twice (the autumn overlap) runs once, at its first occurrence.
 */

export const MIN_INTERVAL_MINUTES = 5;

export interface ParsedCron {
    minutes: number[];
    hours: number[];
    daysOfMonth: number[];
    months: number[];
    /** 0 = Sunday .. 6 = Saturday. */
    daysOfWeek: number[];
    /** The field was `*` (or started with `*`): it does not restrict the day. */
    domAny: boolean;
    dowAny: boolean;
}

export type CronParse = { ok: true; cron: ParsedCron } | { ok: false; error: string };

const ALIASES: Record<string, string> = {
    '@hourly': '0 * * * *',
    '@daily': '0 0 * * *',
    '@midnight': '0 0 * * *',
    '@weekly': '0 0 * * 0',
    '@monthly': '0 0 1 * *',
    '@yearly': '0 0 1 1 *',
    '@annually': '0 0 1 1 *',
};

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
export const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

interface FieldSpec {
    label: string;
    min: number;
    max: number;
    names?: string[];
    /** Added to a name's index to get its value. */
    nameBase?: number;
}

const FIELDS: FieldSpec[] = [
    { label: 'minute', min: 0, max: 59 },
    { label: 'hour', min: 0, max: 23 },
    { label: 'day-of-month', min: 1, max: 31 },
    { label: 'month', min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
    { label: 'day-of-week', min: 0, max: 7, names: DAY_NAMES, nameBase: 0 },
];

function parseValue(raw: string, spec: FieldSpec): number | string {
    if (/^\d+$/.test(raw)) {
        const value = Number(raw);
        if (value < spec.min || value > spec.max) return `${spec.label} “${raw}” is out of range (${spec.min}-${spec.max})`;
        return value;
    }
    if (spec.names) {
        const index = spec.names.indexOf(raw.toUpperCase());
        if (index >= 0) return index + (spec.nameBase ?? 0);
    }
    return `${spec.label} “${raw}” is not a valid value`;
}

function parseField(text: string, spec: FieldSpec): number[] | string {
    if (!text) return `${spec.label} is empty`;
    const out = new Set<number>();
    for (const part of text.split(',')) {
        if (!part) return `${spec.label} has an empty item in “${text}”`;
        const [base, stepText, ...extra] = part.split('/');
        if (extra.length) return `${spec.label} “${part}” has more than one step`;
        let step = 1;
        if (stepText !== undefined) {
            if (!/^\d+$/.test(stepText) || Number(stepText) < 1) return `${spec.label} step “${stepText}” must be a positive number`;
            step = Number(stepText);
        }
        let from: number;
        let to: number;
        if (base === '*') {
            from = spec.min;
            to = spec.max === 7 ? 6 : spec.max;
        } else if (base.includes('-')) {
            const [a, b, ...more] = base.split('-');
            if (more.length || !a || !b) return `${spec.label} range “${base}” is not valid`;
            const lo = parseValue(a, spec);
            const hi = parseValue(b, spec);
            if (typeof lo === 'string') return lo;
            if (typeof hi === 'string') return hi;
            if (lo > hi) return `${spec.label} range “${base}” goes backwards`;
            from = lo;
            to = hi;
        } else {
            const value = parseValue(base, spec);
            if (typeof value === 'string') return value;
            from = value;
            to = stepText !== undefined ? (spec.max === 7 ? 6 : spec.max) : value;
        }
        for (let value = from; value <= to; value += step) out.add(spec.max === 7 && value === 7 ? 0 : value);
    }
    return [...out].sort((a, b) => a - b);
}

/** Parses the expression (no minimum-interval check; see `validateCron`). */
export function parseCron(expression: string): CronParse {
    const trimmed = (expression ?? '').trim().replace(/\s+/g, ' ');
    if (!trimmed) return { ok: false, error: 'The schedule is empty' };
    const expanded = trimmed.startsWith('@') ? ALIASES[trimmed.toLowerCase()] : trimmed;
    if (!expanded) return { ok: false, error: `“${trimmed}” is not a known alias (use @hourly, @daily, @weekly, @monthly or @yearly)` };
    const parts = expanded.split(' ');
    if (parts.length !== 5) return { ok: false, error: `Expected 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}` };
    const values: number[][] = [];
    for (let i = 0; i < 5; i++) {
        const result = parseField(parts[i], FIELDS[i]);
        if (typeof result === 'string') return { ok: false, error: `Invalid ${result}` };
        values.push(result);
    }
    return {
        ok: true,
        cron: {
            minutes: values[0],
            hours: values[1],
            daysOfMonth: values[2],
            months: values[3],
            daysOfWeek: values[4],
            domAny: parts[2].startsWith('*'),
            dowAny: parts[4].startsWith('*'),
        },
    };
}

// ---------------------------------------------------------------------------------------------------------------- timezones

const formatters = new Map<string, Intl.DateTimeFormat>();

export function isValidTimezone(timezone: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: timezone });
        return true;
    } catch {
        return false;
    }
}

function formatter(timezone: string): Intl.DateTimeFormat {
    let found = formatters.get(timezone);
    if (!found) {
        found = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
        formatters.set(timezone, found);
    }
    return found;
}

interface Wall {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
}

function wallOf(ms: number, timezone: string): Wall {
    const wall: Record<string, number> = {};
    for (const part of formatter(timezone).formatToParts(new Date(ms))) if (part.type !== 'literal') wall[part.type] = Number(part.value);
    return { year: wall.year, month: wall.month, day: wall.day, hour: wall.hour % 24, minute: wall.minute, second: wall.second };
}

const wallMs = (wall: Wall) => Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);

/** Milliseconds the zone is ahead of UTC at an instant. */
function offsetAt(ms: number, timezone: string): number {
    return wallMs(wallOf(ms, timezone)) - (ms - (((ms % 1000) + 1000) % 1000));
}

/** The instant a wall-clock time happens in the zone: null when it does not exist, the first one when it happens twice. */
function instantOf(year: number, month: number, day: number, hour: number, minute: number, timezone: string): number | null {
    const naive = Date.UTC(year, month - 1, day, hour, minute, 0);
    const candidates = new Set([naive - offsetAt(naive - 86_400_000, timezone), naive - offsetAt(naive + 86_400_000, timezone)]);
    const valid = [...candidates].filter((ms) => {
        const wall = wallOf(ms, timezone);
        return wall.year === year && wall.month === month && wall.day === day && wall.hour === hour && wall.minute === minute;
    });
    return valid.length ? Math.min(...valid) : null;
}

function daysIn(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayMatches(cron: ParsedCron, year: number, month: number, day: number): boolean {
    if (!cron.months.includes(month)) return false;
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const domHit = cron.daysOfMonth.includes(day);
    const dowHit = cron.daysOfWeek.includes(weekday);
    if (cron.domAny && cron.dowAny) return true;
    if (cron.domAny) return dowHit;
    if (cron.dowAny) return domHit;
    return domHit || dowHit;
}

/** The next `count` run times strictly after `after`, computed in `timezone`. Empty for an invalid cron or timezone. */
export function nextRuns(expression: string, timezone: string, after: Date, count: number): Date[] {
    const parsed = parseCron(expression);
    if (!parsed.ok || !isValidTimezone(timezone) || count <= 0) return [];
    const { cron } = parsed;
    const afterMs = after.getTime();
    const start = wallOf(afterMs, timezone);
    const out: Date[] = [];
    let year = start.year;
    let month = start.month;
    let day = start.day;
    // Eight years covers a 29 February schedule across a non-leap gap.
    const limit = Math.ceil(366 * 8);
    for (let n = 0; n < limit && out.length < count; n++) {
        if (dayMatches(cron, year, month, day)) {
            const times: number[] = [];
            for (const hour of cron.hours) {
                for (const minute of cron.minutes) {
                    const ms = instantOf(year, month, day, hour, minute, timezone);
                    if (ms !== null && ms > afterMs) times.push(ms);
                }
            }
            times.sort((a, b) => a - b);
            for (const ms of times) {
                if (out.length >= count) break;
                if (!out.length || ms > out[out.length - 1].getTime()) out.push(new Date(ms));
            }
        }
        day += 1;
        if (day > daysIn(year, month)) {
            day = 1;
            month += 1;
            if (month > 12) {
                month = 1;
                year += 1;
            }
        }
    }
    return out;
}

/** The smallest gap, in minutes, between runs (looked at over the next 60 runs, in UTC). Null when it runs at most once. */
export function minIntervalMinutes(expression: string): number | null {
    const runs = nextRuns(expression, 'UTC', new Date(Date.UTC(2024, 0, 1)), 60);
    if (runs.length < 2) return null;
    let min = Infinity;
    for (let i = 1; i < runs.length; i++) min = Math.min(min, (runs[i].getTime() - runs[i - 1].getTime()) / 60_000);
    return min;
}

export type CronValidation = { valid: true; error: null } | { valid: false; error: string };

/** Everything wrong with a schedule, in one sentence: the syntax, the timezone, the 5-minute floor, or "never runs". */
export function validateCron(expression: string, timezone = 'UTC'): CronValidation {
    const parsed = parseCron(expression);
    if (!parsed.ok) return { valid: false, error: parsed.error };
    if (!isValidTimezone(timezone)) return { valid: false, error: `“${timezone}” is not a known timezone` };
    const gap = minIntervalMinutes(expression);
    if (gap !== null && gap < MIN_INTERVAL_MINUTES) return { valid: false, error: `This would run every ${gap} minute${gap === 1 ? '' : 's'}; the minimum is every ${MIN_INTERVAL_MINUTES} minutes` };
    if (!nextRuns(expression, timezone, new Date(), 1).length) return { valid: false, error: 'This schedule never runs (for example 31 February)' };
    return { valid: true, error: null };
}

// -------------------------------------------------------------------------------------------------------------------- words

const pad = (value: number) => String(value).padStart(2, '0');

function joinWords(items: string[]): string {
    if (items.length <= 1) return items.join('');
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** `[1,2,3]` -> "1-3"; used for weekdays. */
function isRange(values: number[], lo: number, hi: number): boolean {
    return values.length === hi - lo + 1 && values[0] === lo && values[values.length - 1] === hi;
}

function stepOf(values: number[], min: number, max: number): number | null {
    if (values.length < 2 || values[0] !== min) return null;
    const step = values[1] - values[0];
    for (let i = 1; i < values.length; i++) if (values[i] - values[i - 1] !== step) return null;
    return max - values[values.length - 1] < step ? step : null;
}

/** A plain sentence for a schedule: "Every weekday at 09:00". Falls back to the expression itself when it is too unusual to say. */
export function describeCron(expression: string): string {
    const parsed = parseCron(expression);
    if (!parsed.ok) return 'Invalid schedule';
    const { cron } = parsed;
    const allHours = cron.hours.length === 24;
    const allMinutes = cron.minutes.length === 60;

    // When: the time of day.
    let when: string;
    if (allMinutes && allHours) when = 'Every minute';
    else if (cron.minutes.length > 1 && allHours) {
        const step = stepOf(cron.minutes, 0, 59);
        when = step ? `Every ${step} minutes` : `At minutes ${joinWords(cron.minutes.map(String))} of every hour`;
    } else if (cron.minutes.length === 1 && allHours) when = cron.minutes[0] === 0 ? 'Every hour' : `Every hour at minute ${cron.minutes[0]}`;
    else if (cron.minutes.length === 1 && cron.hours.length > 1 && stepOf(cron.hours, 0, 23)) {
        const step = stepOf(cron.hours, 0, 23)!;
        when = `Every ${step} hours${cron.minutes[0] === 0 ? '' : ` at minute ${cron.minutes[0]}`}`;
    } else if (cron.minutes.length === 1 && cron.hours.length <= 4) when = `at ${joinWords(cron.hours.map((hour) => `${pad(hour)}:${pad(cron.minutes[0])}`))}`;
    else if (cron.hours.length <= 4) when = `at minutes ${joinWords(cron.minutes.map(String))} past ${joinWords(cron.hours.map((hour) => `${pad(hour)}:00`))}`;
    else return `Custom schedule (${expression.trim()})`;

    // Which days.
    const everyDay = cron.domAny && cron.dowAny && cron.months.length === 12;
    const timeIsClock = when.startsWith('at ');
    const monthText = cron.months.length === 12 ? '' : ` in ${joinWords(cron.months.map((month) => MONTH_LABELS[month - 1]))}`;
    let days: string;
    if (cron.domAny && cron.dowAny) days = 'Every day';
    else if (cron.domAny) {
        if (isRange(cron.daysOfWeek, 1, 5)) days = 'Every weekday';
        else if (cron.daysOfWeek.length === 2 && cron.daysOfWeek[0] === 0 && cron.daysOfWeek[1] === 6) days = 'Every weekend day';
        else days = `Every ${joinWords(cron.daysOfWeek.map((day) => WEEKDAY_LABELS[day]))}`;
    } else {
        const dom = `day${cron.daysOfMonth.length > 1 ? 's' : ''} ${joinWords(cron.daysOfMonth.map(String))}`;
        if (cron.dowAny) days = `Every month on ${dom}`;
        else days = `On ${dom} of the month or every ${joinWords(cron.daysOfWeek.map((day) => WEEKDAY_LABELS[day]))}`;
    }
    if (everyDay && !monthText) return timeIsClock ? `Every day ${when}` : when;
    if (timeIsClock) return `${days}${monthText} ${when}`;
    return `${when}${days === 'Every day' ? '' : `, ${days.charAt(0).toLowerCase()}${days.slice(1)}`}${monthText}`;
}
