import { describe, expect, it } from 'vitest';
import type { SettingView } from '@/lib/settings';
import { countSettings, filterSettingGroups, settingMatches } from './filter';

const setting = (over: Partial<SettingView>): SettingView => ({
    key: 'agents.maxSteps',
    group: 'Agents',
    label: 'Maximum steps',
    help: 'How many steps one run may take.',
    type: 'number',
    value: 40,
    source: 'default',
    inherited: { value: 40, source: 'default' },
    default: 40,
    env: null,
    envSet: false,
    scopes: ['global', 'project'],
    requires: null,
    options: null,
    optionsError: null,
    number: { min: 1, max: 200, step: 1, unit: null },
    list: null,
    allowEmpty: false,
    updatedBy: null,
    updatedAt: null,
    ...over,
});

const groups = [
    {
        name: 'Agents',
        settings: [
            setting({}),
            setting({ key: 'agents.autoApprove', label: 'Auto approve', help: 'Approve trusted actions without asking.', type: 'toggle', value: true, source: 'env', env: 'AGENTS_AUTO_APPROVE', envSet: false }),
        ],
    },
    {
        name: 'Limits',
        settings: [
            setting({ key: 'limits.patchBytes', group: 'Limits', label: 'Largest patch', help: 'Refuse a change bigger than this.', value: 2_000_000, number: { min: 1024, max: 10_000_000, step: 1024, unit: 'bytes' } }),
        ],
    },
];

describe('settingMatches', () => {
    it('finds a setting by its key, label or description', () => {
        expect(settingMatches(groups[0].settings[0], 'maxsteps', 'global')).toBe(true);
        expect(settingMatches(groups[0].settings[0], 'maximum steps', 'global')).toBe(true);
        expect(settingMatches(groups[0].settings[0], 'one run may take', 'global')).toBe(true);
    });

    it('finds a setting by where its value comes from', () => {
        expect(settingMatches(groups[0].settings[1], 'environment', 'global')).toBe(true);
        expect(settingMatches(groups[0].settings[1], 'built-in', 'global')).toBe(false);
        expect(settingMatches(groups[0].settings[0], 'built-in', 'global')).toBe(true);
    });

    it('names a project value as inherited when a project scope is shown', () => {
        const inherited = setting({ key: 'assistant.provider', source: 'global' });
        expect(settingMatches(inherited, 'inherited', 'github:acme/app', 'acme/app')).toBe(true);
        expect(settingMatches(inherited, 'set here', 'global')).toBe(true);
    });

    it('requires every typed word, so extra words narrow the result', () => {
        expect(settingMatches(groups[0].settings[0], 'agents steps', 'global')).toBe(true);
        expect(settingMatches(groups[0].settings[0], 'agents limits', 'global')).toBe(false);
    });

    it('matches everything when the query is blank', () => {
        expect(settingMatches(groups[1].settings[0], '   ', 'global')).toBe(true);
    });
});

describe('filterSettingGroups', () => {
    it('keeps matching settings and drops groups left empty', () => {
        const found = filterSettingGroups(groups, 'patch', 'global');
        expect(found).toHaveLength(1);
        expect(found[0]?.name).toBe('Limits');
        expect(found[0]?.settings.map((entry) => entry.key)).toEqual(['limits.patchBytes']);
    });

    it('returns the groups untouched for a blank query', () => {
        expect(filterSettingGroups(groups, '', 'global')).toBe(groups);
    });

    it('can match across groups and counts the rows', () => {
        const found = filterSettingGroups(groups, 'approve trusted', 'global');
        expect(countSettings(found)).toBe(1);
        expect(found[0]?.settings[0]?.key).toBe('agents.autoApprove');
    });

    it('returns nothing when no setting matches', () => {
        expect(filterSettingGroups(groups, 'nonexistent', 'global')).toEqual([]);
    });
});
