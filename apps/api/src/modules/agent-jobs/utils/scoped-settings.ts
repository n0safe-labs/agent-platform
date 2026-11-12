import { dimensionRank } from '@agent-platform/plugin-sdk';
import { matchesPattern } from '../policy/paths';

/**
 * Settings that apply to part of the work: one project, one board, one epic, one sprint, one component, one repository…
 * Which of those exist depends on the platform the work comes from (Jira has boards and epics, GitHub has organizations
 * and Projects boards, GitLab has groups), so a setting names a platform and one of ITS dimensions
 * (see `WorkDimension` in the plugin SDK). They are pure rules; the worker resolves them for the work item it is about to
 * run and the result is layered over the repository's own configuration.
 *
 * The most specific dimension wins for single values (broad to specific by each dimension's rank; within one dimension
 * the lower position first, so the later one wins). The operator's instructions of every matching scope are kept, general
 * first, so an epic adds to the project's guidance instead of replacing it. Path rules only ever add.
 */
export type ScopeDimension = string;

/** The code repository the change is made in: a dimension of every job, whatever platform tracks the work. */
export const REPOSITORY_DIMENSION = 'repository';

/** How much the agent may involve people while it works. */
export const AUTONOMY_MODES = ['interactive', 'autonomous'] as const;
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];
export const isAutonomy = (value: unknown): value is AutonomyMode => typeof value === 'string' && (AUTONOMY_MODES as readonly string[]).includes(value);

/** What a scope may change. Every key is optional: an absent key inherits. */
export interface SettingsOverrides {
    autonomy?: AutonomyMode;
    /** Added to the repository's instructions (never replaces them). */
    instructions?: string;
    harness?: string | null;
    allowAccessRequests?: boolean;
    publishDraftPr?: boolean;
    createIssues?: boolean;
    createSubAgents?: boolean;
    maxSubAgents?: number;
    /** The most model calls one run may use (5 to 500). */
    maxSteps?: number;
    /** How much of the agent's own toolbox it gets. */
    toolPreset?: 'full' | 'no-shell' | 'read-only';
    /** How much care a run gets (see task-effort.ts). */
    effort?: 'auto' | 'quick' | 'standard' | 'thorough';
    /** Added to the repository's path rules. */
    allowedPaths?: string[];
    blockedPaths?: string[];
}

export const OVERRIDE_KEYS = [
    'autonomy',
    'instructions',
    'harness',
    'allowAccessRequests',
    'publishDraftPr',
    'createIssues',
    'createSubAgents',
    'maxSubAgents',
    'maxSteps',
    'toolPreset',
    'effort',
    'allowedPaths',
    'blockedPaths',
] as const satisfies readonly (keyof SettingsOverrides)[];

export interface ScopedSetting {
    id: string;
    name: string;
    enabled: boolean;
    position: number;
    /** Which dimension of the platform's work this applies to (project, board, epic, component, repository…). */
    dimension: ScopeDimension;
    /** The platform whose dimension it is (for `repository`, the code platform); null = any. */
    sourcePlugin: string | null;
    /** A name pattern over the values the work has for that dimension. */
    pattern: string;
    overrides: SettingsOverrides;
}

/** What a piece of work looks like to the scopes: for each dimension, the values the item has. */
export interface WorkSubject {
    sourcePlugin: string;
    /** The code platform the change is made on; defaults to the source platform. */
    codePlugin?: string;
    values: Readonly<Record<string, readonly string[]>>;
}

/** The values of a work item: the platform's own context, plus the work scope and the code repository every job has. */
export function subjectOf(input: { sourcePlugin: string; codePlugin?: string; project: string; repository: string; context?: Readonly<Record<string, readonly string[]>> }): WorkSubject {
    const values: Record<string, string[]> = {};
    for (const [dimension, list] of Object.entries(input.context ?? {})) values[dimension] = [...list];
    values.project = [...new Set([input.project, ...(values.project ?? [])])];
    values[REPOSITORY_DIMENSION] = [input.repository];
    return { sourcePlugin: input.sourcePlugin, ...(input.codePlugin ? { codePlugin: input.codePlugin } : {}), values };
}

/** Keeps only the keys a scope may set, with the right types: stored JSON is never trusted. */
export function cleanOverrides(raw: unknown): SettingsOverrides {
    if (!raw || typeof raw !== 'object') return {};
    const value = raw as Record<string, unknown>;
    const out: SettingsOverrides = {};
    if (isAutonomy(value.autonomy)) out.autonomy = value.autonomy;
    if (typeof value.instructions === 'string' && value.instructions.trim()) out.instructions = value.instructions.trim().slice(0, 20_000);
    if (value.harness === null || (typeof value.harness === 'string' && value.harness.trim())) out.harness = value.harness === null ? null : String(value.harness).trim().slice(0, 64);
    for (const key of ['allowAccessRequests', 'publishDraftPr', 'createIssues', 'createSubAgents'] as const) {
        if (typeof value[key] === 'boolean') out[key] = value[key] as boolean;
    }
    if (typeof value.maxSubAgents === 'number' && Number.isFinite(value.maxSubAgents)) out.maxSubAgents = Math.max(0, Math.min(50, Math.trunc(value.maxSubAgents)));
    if (value.effort === 'auto' || value.effort === 'quick' || value.effort === 'standard' || value.effort === 'thorough') out.effort = value.effort;
    if (value.toolPreset === 'full' || value.toolPreset === 'no-shell' || value.toolPreset === 'read-only') out.toolPreset = value.toolPreset;
    if (typeof value.maxSteps === 'number' && Number.isFinite(value.maxSteps)) out.maxSteps = Math.max(5, Math.min(500, Math.trunc(value.maxSteps)));
    for (const key of ['allowedPaths', 'blockedPaths'] as const) {
        if (Array.isArray(value[key])) out[key] = (value[key] as unknown[]).filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim().slice(0, 300)).slice(0, 100);
    }
    return out;
}

export function scopeApplies(setting: ScopedSetting, subject: WorkSubject): boolean {
    if (!setting.enabled) return false;
    // A repository is a place code lives, so its platform is the code platform; every other dimension belongs to the source.
    const platform = setting.dimension === REPOSITORY_DIMENSION ? (subject.codePlugin ?? subject.sourcePlugin) : subject.sourcePlugin;
    if (setting.sourcePlugin && setting.sourcePlugin !== platform) return false;
    const pattern = setting.pattern.trim() || '*';
    // Patterns compare without case: keys, owners and board names are written many ways.
    return (subject.values[setting.dimension] ?? []).some((value) => matchesPattern(value, pattern));
}

export interface ResolvedSettings {
    overrides: SettingsOverrides;
    /** The scopes that applied, general first (shown on the job). */
    applied: { id: string; name: string; dimension: ScopeDimension }[];
}

/** `ranks` are the platform's own (broad to specific); a dimension it does not rank uses the shared vocabulary. */
export function resolveSettings(settings: readonly ScopedSetting[], subject: WorkSubject, ranks: Readonly<Record<string, number>> = {}): ResolvedSettings {
    const rank = (dimension: string) => ranks[dimension] ?? dimensionRank(dimension);
    const ordered = settings.filter((setting) => scopeApplies(setting, subject)).sort((a, b) => rank(a.dimension) - rank(b.dimension) || a.position - b.position);
    const merged: SettingsOverrides = {};
    const guidance: string[] = [];
    for (const setting of ordered) {
        const o = cleanOverrides(setting.overrides);
        if (o.autonomy) merged.autonomy = o.autonomy;
        if (o.harness !== undefined) merged.harness = o.harness;
        for (const key of ['allowAccessRequests', 'publishDraftPr', 'createIssues', 'createSubAgents'] as const) {
            if (o[key] !== undefined) merged[key] = o[key];
        }
        if (o.maxSubAgents !== undefined) merged.maxSubAgents = o.maxSubAgents;
        if (o.maxSteps !== undefined) merged.maxSteps = o.maxSteps;
        if (o.toolPreset) merged.toolPreset = o.toolPreset;
        if (o.effort) merged.effort = o.effort;
        if (o.instructions) guidance.push(setting.name ? `## ${setting.name} (${setting.dimension})\n${o.instructions}` : `## ${setting.dimension} ${setting.pattern}\n${o.instructions}`);
        for (const key of ['allowedPaths', 'blockedPaths'] as const) {
            if (o[key]?.length) merged[key] = [...new Set([...(merged[key] ?? []), ...o[key]!])];
        }
    }
    if (guidance.length) merged.instructions = guidance.join('\n\n');
    return { overrides: merged, applied: ordered.map((setting) => ({ id: setting.id, name: setting.name, dimension: setting.dimension })) };
}

/** The fields of a repository configuration the scopes may change. */
export interface ConfigLike {
    autonomy?: string | null;
    instructions?: string | null;
    harness?: string | null;
    allowAccessRequests?: boolean | null;
    publishDraftPr?: boolean | null;
    createIssues?: boolean | null;
    createSubAgents?: boolean | null;
    maxSubAgents?: number | null;
    maxSteps?: number | null;
    toolPreset?: string | null;
    effort?: string | null;
    allowedPaths?: string[] | null;
    blockedPaths?: string[] | null;
}

/** Layers the resolved overrides over a configuration. Returns the configuration itself when nothing applies. */
export function applyOverrides<T extends ConfigLike>(config: T | null, overrides: SettingsOverrides): T | null {
    if (!config || !Object.keys(overrides).length) return config;
    const next: ConfigLike = { ...config };
    if (overrides.autonomy) next.autonomy = overrides.autonomy;
    if (overrides.harness !== undefined) next.harness = overrides.harness;
    for (const key of ['allowAccessRequests', 'publishDraftPr', 'createIssues', 'createSubAgents'] as const) {
        if (overrides[key] !== undefined) next[key] = overrides[key];
    }
    if (overrides.maxSubAgents !== undefined) next.maxSubAgents = overrides.maxSubAgents;
    if (overrides.maxSteps !== undefined) next.maxSteps = overrides.maxSteps;
    if (overrides.toolPreset) next.toolPreset = overrides.toolPreset;
    if (overrides.effort) next.effort = overrides.effort;
    if (overrides.instructions) next.instructions = [config.instructions?.trim(), overrides.instructions].filter(Boolean).join('\n\n');
    if (overrides.allowedPaths?.length) next.allowedPaths = [...new Set([...(config.allowedPaths ?? []), ...overrides.allowedPaths])];
    if (overrides.blockedPaths?.length) next.blockedPaths = [...new Set([...(config.blockedPaths ?? []), ...overrides.blockedPaths])];
    return next as T;
}

/** The mode a job runs in: a stored value that is not a known mode means interactive. */
export function autonomyOf(config: { autonomy?: string | null } | null | undefined): AutonomyMode {
    return isAutonomy(config?.autonomy) ? config.autonomy : 'interactive';
}
