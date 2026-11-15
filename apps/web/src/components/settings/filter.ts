import { provenanceLabel, type SettingsOverview, type SettingView } from '@/lib/settings';

type Groups = SettingsOverview['groups'];

/** The words a setting can be found by: its key, label, help, source and provenance, plus who last changed it. */
export function settingSearchText(setting: SettingView, scope: string, projectTitle?: string | null): string {
    return [
        setting.key,
        setting.label,
        setting.help,
        setting.group,
        setting.source,
        provenanceLabel(setting.source, scope, projectTitle),
        setting.env ?? '',
        setting.updatedBy ?? '',
    ]
        .join(' ')
        .toLowerCase();
}

/** Every typed word must appear somewhere in the setting, so "project timeout" narrows instead of widening. */
export function settingMatches(setting: SettingView, query: string, scope: string, projectTitle?: string | null): boolean {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    const haystack = settingSearchText(setting, scope, projectTitle);
    return terms.every((term) => haystack.includes(term));
}

/** Groups with only the settings that match, and groups left empty dropped. */
export function filterSettingGroups(groups: Groups, query: string, scope: string, projectTitle?: string | null): Groups {
    if (!query.trim()) return groups;
    return groups
        .map((group) => ({ ...group, settings: group.settings.filter((setting) => settingMatches(setting, query, scope, projectTitle)) }))
        .filter((group) => group.settings.length > 0);
}

export function countSettings(groups: Groups): number {
    return groups.reduce((total, group) => total + group.settings.length, 0);
}
