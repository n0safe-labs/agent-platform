import type { SettingsOverview, SettingValue } from '@/lib/settings';
import { downloadText } from '@/lib/studio';

/**
 * Keys that look like they hold a secret. The settings registry promises secrets are never settings, so this is a
 * belt-and-braces guard for future keys; it also covers a hypothetical `secret` type without ever asking a secret store.
 */
const SECRET_KEY = /(secret|token|passw|credential|api[-_]?key|private[-_]?key|access[-_]?key)/i;

export interface SettingsExport {
    scope: string;
    exportedAt: string;
    /** Effective values only: what applies in this scope, never the inherited/default duplicates. */
    values: Record<string, SettingValue | null>;
    /** Keys whose value was withheld, and replaced by null in `values`. */
    redacted: string[];
}

/** A JSON-ready snapshot of every effective setting, with anything secret-shaped withheld. */
export function settingsExport(overview: SettingsOverview, scope: string, now: Date = new Date()): SettingsExport {
    const values: Record<string, SettingValue | null> = {};
    const redacted: string[] = [];
    for (const group of overview.groups) {
        for (const setting of group.settings) {
            if ((setting.type as string) === 'secret' || SECRET_KEY.test(setting.key)) {
                values[setting.key] = null;
                redacted.push(setting.key);
            } else {
                values[setting.key] = setting.value;
            }
        }
    }
    return { scope, exportedAt: now.toISOString(), values, redacted };
}

export function settingsFileName(scope: string, now: Date = new Date()): string {
    const where = scope === 'global' ? 'global' : scope.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
    return `settings-${where || 'scope'}-${now.toISOString().slice(0, 10)}.json`;
}

/** Download the current effective values; the browser guard in `downloadText` makes this safe outside a DOM. */
export function downloadSettings(overview: SettingsOverview, scope: string, now: Date = new Date()): SettingsExport {
    const payload = settingsExport(overview, scope, now);
    downloadText(settingsFileName(scope, now), JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    return payload;
}
