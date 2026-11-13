import { describe, expect, it } from 'vitest';
import { addListItems, dependencyHint, describeChange, formatBytes, formatValue, isOwnValue, parseListInput, provenanceLabel, validateDraft, valuesEqual, visibleGroups, type AuditEntry, type SettingView, type SettingsOverview } from './settings';

const base = { help: '', group: 'Limits', label: 'x', value: 1, source: 'default', inherited: { value: 1, source: 'default' }, default: 1, env: null, envSet: false, scopes: ['global'], requires: null, options: null, optionsError: null, number: null, list: null, allowEmpty: false, updatedBy: null, updatedAt: null } as const;
const make = (extra: Partial<SettingView>): SettingView => ({ ...base, key: 'k', type: 'toggle', scopes: ['global'], ...extra }) as SettingView;

describe('provenance', () => {
    it('words each source', () => {
        expect(provenanceLabel('env', 'global')).toBe('Using the environment default');
        expect(provenanceLabel('global', 'global')).toBe('Set here');
        expect(provenanceLabel('global', 'github:acme/app')).toBe('Inherited from everywhere');
        expect(provenanceLabel('project', 'github:acme/app', 'App')).toBe('Set for project App');
        expect(provenanceLabel('project', 'github:acme/app')).toBe('Set for project acme/app');
        expect(provenanceLabel('default', 'global')).toBe('Using the built-in default');
    });
    it('knows an own value', () => {
        expect(isOwnValue('global', 'global')).toBe(true);
        expect(isOwnValue('global', 'github:a/b')).toBe(false);
        expect(isOwnValue('project', 'github:a/b')).toBe(true);
    });
});

describe('formatting', () => {
    it('formats bytes, units, booleans and option labels', () => {
        expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
        expect(formatBytes(2048)).toBe('2 KB');
        expect(formatBytes(1500)).toBe('1500 bytes');
        const number = make({ type: 'number', number: { min: 1, max: 9, step: 1, unit: 'seconds' } });
        expect(formatValue(number, 30)).toBe('30 seconds');
        expect(formatValue(make({}), true)).toBe('on');
        expect(formatValue(make({ options: [{ value: 'a', label: 'Alpha' }] }), ['a', 'z'])).toBe('Alpha, z');
        expect(formatValue(make({}), [])).toBe('none');
        expect(formatValue(make({}), '')).toBe('automatic');
    });
    it('compares values', () => {
        expect(valuesEqual(['a'], ['a'])).toBe(true);
        expect(valuesEqual(['a'], ['b'])).toBe(false);
        expect(valuesEqual(1, 1)).toBe(true);
    });
});

describe('lists', () => {
    it('splits pasted text and avoids repeats', () => {
        expect(parseListInput('a.com, b.org\nA.com;c.io')).toEqual(['a.com', 'b.org', 'c.io']);
        expect(addListItems(['a.com'], 'A.com b.org')).toEqual(['a.com', 'b.org']);
    });
});

describe('validateDraft', () => {
    const number = make({ type: 'number', number: { min: 1, max: 100, step: 1, unit: 'jobs' } });
    it('checks numbers', () => {
        expect(validateDraft(number, 4)).toBeNull();
        expect(validateDraft(number, 500)).toBe('Must be between 1 and 100 jobs');
        expect(validateDraft(number, 2.5)).toBe('Must be a whole number');
        expect(validateDraft(number, Number.NaN)).toBe('Enter a number');
    });
    it('checks urls and selects', () => {
        const url = make({ type: 'url', allowEmpty: true });
        expect(validateDraft(url, '')).toBeNull();
        expect(validateDraft(url, 'https://x.io')).toBeNull();
        expect(validateDraft(url, 'ftp://x')).toBe('Must be an http(s) address');
        expect(validateDraft(make({ type: 'select' }), '')).toBe('Choose an option');
    });
});

describe('dependencies and groups', () => {
    it('hints only while unmet', () => {
        expect(dependencyHint(make({ requires: { key: 'a', label: 'A', hint: 'Needs web access to be on', met: false } }))).toBe('Needs web access to be on');
        expect(dependencyHint(make({ requires: { key: 'a', label: 'A', hint: 'h', met: true } }))).toBeNull();
        expect(dependencyHint(make({}))).toBeNull();
    });
    it('hides global-only settings in a project scope and drops empty groups', () => {
        const overview = { scope: 'global', projects: [], projectsError: null, groups: [{ name: 'Web access', settings: [make({ key: 'w', scopes: ['global', 'project'] })] }, { name: 'Limits', settings: [make({ key: 'l' })] }] } as SettingsOverview;
        expect(visibleGroups(overview, 'global').map((g) => g.name)).toEqual(['Web access', 'Limits']);
        expect(visibleGroups(overview, 'github:a/b').map((g) => g.name)).toEqual(['Web access']);
    });
});

describe('audit lines', () => {
    const entry = (old: AuditEntry['old'], next: AuditEntry['new']): AuditEntry => ({ id: '1', key: 'k', label: 'K', scope: 'global', old, new: next, actor: 'me', at: '2026-01-01T00:00:00Z' });
    it('describes set, change and reset', () => {
        expect(describeChange(entry(null, true))).toBe('Set to on');
        expect(describeChange(entry(false, true))).toBe('Changed from off to on');
        expect(describeChange(entry(5, null))).toBe('Reset to the inherited value (was 5)');
    });
});
