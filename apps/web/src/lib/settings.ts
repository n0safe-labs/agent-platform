import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';

export type SettingsOverview = InferContractRouterOutputs<AppContract>['settings']['overview'];
export type SettingView = SettingsOverview['groups'][number]['settings'][number];
export type SettingValue = SettingView['value'];
export type SettingSource = SettingView['source'];
export type AuditEntry = InferContractRouterOutputs<AppContract>['settings']['audit']['entries'][number];

export const GLOBAL_SCOPE = 'global';

export function valuesEqual(a: SettingValue | undefined, b: SettingValue | undefined): boolean {
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((entry, index) => entry === b[index]);
    return a === b;
}

export function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MB`;
    if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KB`;
    return `${bytes} bytes`;
}

/** A value as a person reads it (never raw JSON). */
export function formatValue(setting: Pick<SettingView, 'type' | 'number' | 'options'>, value: SettingValue | null | undefined): string {
    if (value === null || value === undefined) return 'nothing';
    if (typeof value === 'boolean') return value ? 'on' : 'off';
    if (Array.isArray(value)) {
        if (!value.length) return 'none';
        return value.map((entry) => setting.options?.find((option) => option.value === entry)?.label ?? entry).join(', ');
    }
    if (typeof value === 'number') {
        if (setting.number?.unit === 'bytes') return formatBytes(value);
        return setting.number?.unit ? `${value} ${setting.number.unit}` : String(value);
    }
    if (value === '') return 'automatic';
    return setting.options?.find((option) => option.value === value)?.label ?? value;
}

/** Where the shown value comes from, in words. `projectTitle` names the project scope being edited. */
export function provenanceLabel(source: SettingSource, scope: string, projectTitle?: string | null): string {
    switch (source) {
        case 'project':
            return `Set for project ${projectTitle || scope.split(':').slice(1).join(':')}`;
        case 'global':
            return scope === GLOBAL_SCOPE ? 'Set here' : 'Inherited from everywhere';
        case 'env':
            return 'Using the environment default';
        default:
            return 'Using the built-in default';
    }
}

/** In a project scope the value is "own" only when it comes from that project; everywhere, when it is set here. */
export function isOwnValue(source: SettingSource, scope: string): boolean {
    return scope === GLOBAL_SCOPE ? source === 'global' : source === 'project';
}

/** Settings and groups that can be edited in the scope (project scope hides the global-only ones). */
export function visibleGroups(overview: SettingsOverview | undefined, scope: string): SettingsOverview['groups'] {
    if (!overview) return [];
    return overview.groups
        .map((group) => ({ ...group, settings: scope === GLOBAL_SCOPE ? group.settings : group.settings.filter((setting) => setting.scopes.includes('project')) }))
        .filter((group) => group.settings.length > 0);
}

export const groupAnchor = (name: string): string => `settings-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

/** "Needs web access to be on", only while the requirement is not met. */
export function dependencyHint(setting: Pick<SettingView, 'requires'>): string | null {
    return setting.requires && !setting.requires.met ? setting.requires.hint : null;
}

/** Split typed or pasted text into list items (commas, spaces and new lines), without repeats. */
export function parseListInput(text: string): string[] {
    const out: string[] = [];
    for (const piece of text.split(/[\s,;]+/)) {
        const item = piece.trim();
        if (item && !out.some((other) => other.toLowerCase() === item.toLowerCase())) out.push(item);
    }
    return out;
}

export function addListItems(list: string[], text: string): string[] {
    const next = [...list];
    for (const item of parseListInput(text)) if (!next.some((other) => other.toLowerCase() === item.toLowerCase())) next.push(item);
    return next;
}

/** The same rules the server applies, so most mistakes show up before saving. */
export function validateDraft(setting: SettingView, draft: SettingValue): string | null {
    switch (setting.type) {
        case 'number': {
            if (typeof draft !== 'number' || !Number.isFinite(draft)) return 'Enter a number';
            const { min, max, step, unit } = setting.number ?? { min: 0, max: Number.MAX_SAFE_INTEGER, step: 1, unit: null };
            if (Number.isInteger(step) && !Number.isInteger(draft)) return 'Must be a whole number';
            if (draft < min || draft > max) return `Must be between ${min} and ${max}${unit ? ` ${unit}` : ''}`;
            return null;
        }
        case 'url':
            if (draft === '' && setting.allowEmpty) return null;
            try {
                const url = new URL(String(draft));
                return url.protocol === 'http:' || url.protocol === 'https:' ? null : 'Must be an http(s) address';
            } catch {
                return 'Must be an http(s) address';
            }
        case 'list':
            return Array.isArray(draft) && draft.length > (setting.list?.maxItems ?? 100) ? `At most ${setting.list?.maxItems ?? 100} entries` : null;
        case 'select':
            if (draft === '' && !setting.allowEmpty) return 'Choose an option';
            return null;
        default:
            return null;
    }
}

/** One line for the audit panel. */
export function describeChange(entry: AuditEntry, setting?: Pick<SettingView, 'type' | 'number' | 'options'>): string {
    const shape = setting ?? { type: 'text' as const, number: null, options: null };
    if (entry.new === null) return `Reset to the inherited value (was ${formatValue(shape, entry.old)})`;
    if (entry.old === null) return `Set to ${formatValue(shape, entry.new)}`;
    return `Changed from ${formatValue(shape, entry.old)} to ${formatValue(shape, entry.new)}`;
}
