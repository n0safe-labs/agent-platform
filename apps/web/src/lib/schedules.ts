/** Scheduled runs as the form collects them: friendly presets that become a cron expression, and back. Pure helpers, no UI. */
import { NO_FIELDS, buildReviewRequest } from './review-target';
import type { ReviewMode, ReviewTarget, TargetFields, TargetKind } from './review-target';

export type Preset =
    | { kind: 'hourly'; minute: number }
    | { kind: 'daily'; hour: number; minute: number }
    | { kind: 'weekdays'; hour: number; minute: number }
    | { kind: 'weekly'; day: number; hour: number; minute: number }
    | { kind: 'monthly'; day: number; hour: number; minute: number };

export type PresetKind = Preset['kind'] | 'advanced';

export const PRESET_KINDS: Array<{ value: PresetKind; label: string }> = [
    { value: 'hourly', label: 'Every hour' },
    { value: 'daily', label: 'Every day at…' },
    { value: 'weekdays', label: 'Weekdays at…' },
    { value: 'weekly', label: 'Every week on… at…' },
    { value: 'monthly', label: 'Every month on day… at…' },
    { value: 'advanced', label: 'Advanced (cron)' },
];

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function presetToCron(preset: Preset): string {
    switch (preset.kind) {
        case 'hourly': return `${preset.minute} * * * *`;
        case 'daily': return `${preset.minute} ${preset.hour} * * *`;
        case 'weekdays': return `${preset.minute} ${preset.hour} * * 1-5`;
        case 'weekly': return `${preset.minute} ${preset.hour} * * ${preset.day}`;
        case 'monthly': return `${preset.minute} ${preset.hour} ${preset.day} * *`;
    }
}

const num = (text: string, min: number, max: number): number | null => (/^\d+$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : null);

/** The preset a cron expression is exactly equal to, or null (it then belongs in the Advanced field). */
export function cronToPreset(cron: string): Preset | null {
    const parts = cron.trim().split(/\s+/);
    if (parts.length !== 5) return null;
    const [m, h, dom, month, dow] = parts as [string, string, string, string, string];
    const minute = num(m, 0, 59);
    if (minute === null || month !== '*') return null;
    if (h === '*' && dom === '*' && dow === '*') return { kind: 'hourly', minute };
    const hour = num(h, 0, 23);
    if (hour === null) return null;
    if (dom === '*' && dow === '*') return { kind: 'daily', hour, minute };
    if (dom === '*' && dow === '1-5') return { kind: 'weekdays', hour, minute };
    if (dom === '*') {
        const day = num(dow, 0, 6);
        return day === null ? null : { kind: 'weekly', day, hour, minute };
    }
    if (dow === '*') {
        const day = num(dom, 1, 31);
        return day === null ? null : { kind: 'monthly', day, hour, minute };
    }
    return null;
}

export const pad2 = (value: number) => String(value).padStart(2, '0');

/** `09:30` -> hour and minute; null when not a time. */
export function parseTime(text: string): { hour: number; minute: number } | null {
    const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
    if (!match) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

export const formatTime = (hour: number, minute: number) => `${pad2(hour)}:${pad2(minute)}`;

/** A preset's defaults when the person switches to it. */
export function defaultPreset(kind: Exclude<PresetKind, 'advanced'>): Preset {
    switch (kind) {
        case 'hourly': return { kind, minute: 0 };
        case 'daily': return { kind, hour: 9, minute: 0 };
        case 'weekdays': return { kind, hour: 9, minute: 0 };
        case 'weekly': return { kind, day: 1, hour: 9, minute: 0 };
        case 'monthly': return { kind, day: 1, hour: 9, minute: 0 };
    }
}

// ------------------------------------------------------------------------------------------------------------------ time words

/** "in 5m", "in 3h", "in 2d" for a future time; "now" when it is due. */
export function relativeFuture(iso: string | null | undefined, now = Date.now()): string {
    if (!iso) return '—';
    const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
    if (Number.isNaN(seconds)) return '—';
    if (seconds <= 30) return 'now';
    if (seconds < 3600) return `in ${Math.max(1, Math.round(seconds / 60))}m`;
    const hours = Math.round(seconds / 3600);
    if (hours < 48) return `in ${hours}h`;
    return `in ${Math.round(hours / 24)}d`;
}

export type RunStatus = 'started' | 'skipped' | 'failed';

export function runStatusMeta(status: RunStatus | null): { label: string; tone: 'ok' | 'warn' | 'err' | 'plain' } {
    switch (status) {
        case 'started': return { label: 'Started', tone: 'ok' };
        case 'skipped': return { label: 'Skipped', tone: 'warn' };
        case 'failed': return { label: 'Failed', tone: 'err' };
        default: return { label: 'Never run', tone: 'plain' };
    }
}

export interface RunCsvRow {
    at: string;
    status: string;
    jobId: string | null;
    message: string;
}

/** Quote every cell and neutralise spreadsheet formulas, so a message cannot run in Excel. */
const csvCell = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? "'" : '')}${value.replace(/"/g, '""')}"`;

/** Run history as CSV: timestamp, status, jobId, message. */
export function runsToCsv(rows: RunCsvRow[]): string {
    const header = ['timestamp', 'status', 'jobId', 'message'].map(csvCell).join(',');
    return [header, ...rows.map((row) => [row.at, row.status, row.jobId ?? '', row.message].map(csvCell).join(','))].join('\n');
}

export function groupSchedules<T extends { enabled: boolean }>(schedules: T[]): { active: T[]; paused: T[] } {
    return { active: schedules.filter((entry) => entry.enabled), paused: schedules.filter((entry) => !entry.enabled) };
}

export interface ScheduleFilters {
    query: string;
    enabled: 'all' | 'active' | 'paused';
    mode: ReviewMode | 'all';
    /** A scope exactly as stored (`<platform>:<project>`), or 'all'. */
    project: string;
}

export interface FilterableSchedule {
    name: string;
    scope: string | null;
    repository: string | null;
    cronText: string;
    mode: ReviewMode;
    enabled: boolean;
}

/** Search over what a schedule is called and where it runs, plus the enabled, mode and project filters. */
export function filterSchedules<T extends FilterableSchedule>(schedules: T[], filters: ScheduleFilters): T[] {
    const needle = filters.query.trim().toLowerCase();
    return schedules.filter((schedule) => {
        if (filters.enabled === 'active' && !schedule.enabled) return false;
        if (filters.enabled === 'paused' && schedule.enabled) return false;
        if (filters.mode !== 'all' && schedule.mode !== filters.mode) return false;
        if (filters.project !== 'all' && schedule.scope !== filters.project) return false;
        if (!needle) return true;
        return [schedule.name, schedule.scope ?? '', schedule.repository ?? '', schedule.cronText].some((text) => text.toLowerCase().includes(needle));
    });
}

export interface BulkEnabledFailure {
    name: string;
    error: string;
}

/** Applies `enabled` one schedule at a time, so one refusal does not hide the rest. */
export async function updateEnabledSequentially<T extends { id: string; name: string }>(
    schedules: T[],
    enabled: boolean,
    update: (id: string, enabled: boolean) => Promise<unknown>,
): Promise<{ updated: number; failures: BulkEnabledFailure[] }> {
    let updated = 0;
    const failures: BulkEnabledFailure[] = [];
    for (const schedule of schedules) {
        try {
            await update(schedule.id, enabled);
            updated += 1;
        } catch (error) {
            failures.push({ name: schedule.name, error: error instanceof Error ? error.message : String(error) });
        }
    }
    return { updated, failures };
}

// -------------------------------------------------------------------------------------------------------------------- zones

export const COMMON_TIMEZONES = ['UTC', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Tokyo', 'Asia/Kolkata', 'Australia/Sydney'];

export function browserTimezone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

/** Every zone the browser knows, falling back to the short list. */
export function allTimezones(): string[] {
    try {
        const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone');
        if (supported?.length) return [...new Set(['UTC', ...supported])];
    } catch {
        // fall through
    }
    return COMMON_TIMEZONES;
}

export function filterTimezones(zones: string[], query: string): string[] {
    const needle = query.trim().toLowerCase().replace(/\s+/g, '_');
    return needle ? zones.filter((zone) => zone.toLowerCase().includes(needle)) : zones;
}

// --------------------------------------------------------------------------------------------------------------------- form

export type Overlap = 'skip' | 'allow';

export interface ScheduleForm {
    name: string;
    mode: ReviewMode;
    kind: TargetKind;
    fields: TargetFields;
    place?: { platform: string; id: string } | undefined;
    repository: string;
    instruction: string;
    environment: string;
    playbookId: string;
    /** One `name=value` per line. */
    variables: string;
    cron: string;
    timezone: string;
    overlap: Overlap;
    enabled: boolean;
}

export const emptyForm = (timezone = 'UTC'): ScheduleForm => ({
    name: '',
    mode: 'review',
    kind: 'repository',
    fields: NO_FIELDS,
    repository: '',
    instruction: '',
    environment: '',
    playbookId: '',
    variables: '',
    cron: '0 9 * * 1',
    timezone,
    overlap: 'skip',
    enabled: true,
});

export function parseVariables(text: string): { variables: Record<string, string> } | { error: string } {
    const variables: Record<string, string> = {};
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        const at = line.indexOf('=');
        const key = at < 0 ? '' : line.slice(0, at).trim();
        if (!key) return { error: `“${line.trim()}” is not name=value.` };
        variables[key] = line.slice(at + 1).trim();
    }
    return { variables };
}

export interface ScheduleInputBody {
    name: string;
    scope?: string;
    repository?: string;
    cron: string;
    timezone: string;
    mode: ReviewMode;
    target: ReviewTarget;
    instruction?: string;
    environment?: string;
    playbookId?: string;
    variables: Record<string, string>;
    enabled: boolean;
    overlap: Overlap;
}

/** The request the form describes (the same target and place checks as the Reviews form), or what is missing. */
export function buildScheduleInput(form: ScheduleForm): { input: ScheduleInputBody } | { error: string } {
    const name = form.name.trim();
    if (!name) return { error: 'Give the schedule a name.' };
    const built = buildReviewRequest({ mode: form.mode, kind: form.kind, fields: form.fields, place: form.place, repository: form.repository, instruction: form.instruction, environment: form.environment, focus: '', reportTo: '' });
    if ('error' in built) return built;
    const vars = parseVariables(form.variables);
    if ('error' in vars) return vars;
    const { request } = built;
    const input: ScheduleInputBody = {
        name: name.slice(0, 120),
        cron: form.cron.trim(),
        timezone: form.timezone,
        mode: request.mode,
        target: request.target,
        variables: form.playbookId ? vars.variables : {},
        enabled: form.enabled,
        overlap: form.overlap,
    };
    if (request.scope) input.scope = `${request.platform ?? ''}:${request.scope}`.replace(/^:/, '');
    if (request.repository) input.repository = request.repository;
    if (request.instruction) input.instruction = request.instruction;
    if (request.environment) input.environment = request.environment;
    if (form.playbookId) input.playbookId = form.playbookId;
    return { input };
}

/** A target as the form fields that would build it. */
export function targetToFields(target: ReviewTarget): { kind: TargetKind; fields: TargetFields } {
    const fields = { ...NO_FIELDS };
    switch (target.type) {
        case 'url': fields.url = target.url; break;
        case 'ticket':
        case 'pull_request': fields.number = String(target.number); break;
        case 'release': fields.tag = target.tag; fields.previousTag = target.previousTag ?? ''; break;
        case 'range': fields.base = target.base; fields.head = target.head; break;
        case 'commits': fields.commits = target.shas.join('\n'); break;
        case 'repository': fields.ref = target.ref ?? ''; fields.paths = target.paths.join('\n'); break;
        case 'diff': fields.title = target.title; fields.patch = target.patch; break;
        case 'text': fields.title = target.title; fields.body = target.body; break;
        case 'task': break;
    }
    return { kind: target.type, fields };
}

export interface ScheduleLike {
    name: string;
    scope: string | null;
    repository: string | null;
    cron: string;
    timezone: string;
    mode: ReviewMode;
    target: ReviewTarget;
    instruction: string | null;
    environment: string | null;
    playbookId: string | null;
    variables: Record<string, string>;
    overlap: Overlap;
    enabled: boolean;
}

/** `<platform>:<project>` into the picker's value. */
export function splitScope(scope: string | null): { platform: string; id: string } | undefined {
    if (!scope) return undefined;
    const colon = scope.indexOf(':');
    return colon > 0 ? { platform: scope.slice(0, colon), id: scope.slice(colon + 1) } : undefined;
}

export function scheduleToForm(schedule: ScheduleLike): ScheduleForm {
    const { kind, fields } = targetToFields(schedule.target);
    return {
        name: schedule.name,
        mode: schedule.mode,
        kind,
        fields,
        place: splitScope(schedule.scope),
        repository: schedule.repository ?? '',
        instruction: schedule.instruction ?? '',
        environment: schedule.environment ?? '',
        playbookId: schedule.playbookId ?? '',
        variables: Object.entries(schedule.variables).map(([key, value]) => `${key}=${value}`).join('\n'),
        cron: schedule.cron,
        timezone: schedule.timezone,
        overlap: schedule.overlap,
        enabled: schedule.enabled,
    };
}

// ------------------------------------------------------------------------------------------------------------------ examples

export interface ScheduleExample {
    id: string;
    title: string;
    blurb: string;
    form: Partial<ScheduleForm>;
}

export const EXAMPLES: ScheduleExample[] = [
    {
        id: 'dependencies',
        title: 'Weekly dependency review',
        blurb: 'Every Monday at 09:00, look for outdated or vulnerable dependencies.',
        form: { name: 'Weekly dependency review', mode: 'review', kind: 'repository', cron: '0 9 * * 1', instruction: 'Review the dependencies: list outdated or vulnerable packages, say which updates are risky, and which can be done safely this week.' },
    },
    {
        id: 'smoke',
        title: 'Nightly smoke test of staging',
        blurb: 'Every night at 02:00, try the main flows on staging and report what broke.',
        form: { name: 'Nightly staging smoke test', mode: 'test', kind: 'task', cron: '0 2 * * *', environment: 'staging', instruction: 'Smoke test the main user flows (sign in, the core feature, checkout if any) and report anything that fails or looks slower than usual.' },
    },
    {
        id: 'stale-prs',
        title: 'Monday digest of stale pull requests',
        blurb: 'Every Monday at 08:30, list pull requests nobody touched for a week.',
        form: { name: 'Stale pull requests digest', mode: 'investigate', kind: 'task', cron: '30 8 * * 1', instruction: 'List the open pull requests with no activity for 7 days or more: title, author, what they are waiting for, and who should unblock them.' },
    },
];

/** An example as a full form (the person still picks the project). */
export function exampleForm(example: ScheduleExample, timezone: string): ScheduleForm {
    return { ...emptyForm(timezone), ...example.form };
}
