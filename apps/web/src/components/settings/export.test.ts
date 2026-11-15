import { describe, expect, it } from 'vitest';
import type { SettingsOverview } from '@/lib/settings';
import { settingsExport } from './export';

const setting = (key: string, value: string | number | boolean | string[]) => ({
    key,
    group: 'Agents',
    label: key,
    help: '',
    type: 'text' as const,
    value,
    source: 'global' as const,
    inherited: { value, source: 'global' as const },
    default: value,
    env: null,
    envSet: false,
    scopes: ['global' as const],
    requires: null,
    options: null,
    optionsError: null,
    number: null,
    list: null,
    allowEmpty: false,
    updatedBy: null,
    updatedAt: null,
});

const overview: SettingsOverview = {
    scope: 'global',
    groups: [{ name: 'Agents', settings: [setting('agents.maxSteps', 40), setting('secrets.githubToken', 'ghp_example')] }],
    projects: [],
    projectsError: null,
};

describe('settingsExport', () => {
    it('exports effective values and withholds secret-shaped ones', () => {
        const payload = settingsExport(overview, 'global', new Date('2026-01-10T12:00:00.000Z'));
        expect(payload.values['agents.maxSteps']).toBe(40);
        expect(payload.values['secrets.githubToken']).toBeNull();
        expect(payload.redacted).toEqual(['secrets.githubToken']);
        expect(payload.exportedAt).toBe('2026-01-10T12:00:00.000Z');
        expect(JSON.stringify(payload)).not.toContain('ghp_example');
    });
});
