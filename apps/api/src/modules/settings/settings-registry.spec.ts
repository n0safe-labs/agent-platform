import { describe, expect, it } from 'vitest';
import {
    SETTINGS,
    SETTING_GROUPS,
    findSetting,
    isValidScope,
    parseEnvValue,
    requirementMet,
    resolveSetting,
    scopeAllowed,
    shapeMcpOptions,
    shapeModelOptions,
    shapeProjectOptions,
    shapeProviderOptions,
    validateSetting,
} from './settings-registry';

const def = (key: string) => {
    const found = findSetting(key);
    if (!found) throw new Error(`missing ${key}`);
    return found;
};

describe('registry shape', () => {
    it('has unique dotted keys, known groups, and no secret-typed setting', () => {
        const keys = SETTINGS.map((entry) => entry.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const entry of SETTINGS) {
            expect(entry.key).toMatch(/^[a-z]+\.[A-Za-z]+$/);
            expect(SETTING_GROUPS).toContain(entry.group);
            expect(entry.scopes).toContain('global');
            expect(entry.type as string).not.toBe('secret');
            expect(entry.help.length).toBeGreaterThan(10);
            if (entry.requires) expect(findSetting(entry.requires.key)).toBeTruthy();
        }
    });

    it('covers the environment keys it replaces', () => {
        const envs = SETTINGS.map((entry) => entry.env);
        for (const name of ['AGENT_WEB_MODE', 'AGENT_WEB_HOSTS', 'AGENT_SEARCH_URL', 'AGENT_EXPLORE', 'AGENT_AUTO_APPROVE', 'AGENT_REQUESTABLE_SECRETS', 'AGENT_ASSISTANT_PROVIDER', 'AGENT_ASSISTANT_MODEL', 'ORCHESTRATOR_MODE', 'ORCHESTRATOR_INTERVAL_SECONDS']) {
            expect(envs).toContain(name);
        }
    });

    it('allows a project scope only where it makes sense', () => {
        expect(SETTINGS.filter((entry) => entry.scopes.includes('project')).map((entry) => entry.key).sort()).toEqual(['agents.autoApprove', 'agents.ciFollowUp', 'agents.ciFollowUpRounds', 'agents.dryRun', 'agents.explore', 'agents.selfCritique', 'budgets.action', 'budgets.modelLimits', 'budgets.monthlyUsd', 'budgets.perJobUsd', 'budgets.softMonthlyUsd', 'ci.investigateFailures', 'ci.maxInvestigationsPerDay', 'github.autoAssignLabel', 'github.autoAssignMaxPerDay', 'github.autoTriage', 'github.autoTriageLabels', 'github.autoTriageMaxPerDay', 'github.mergeQueue', 'github.reviewSlaHours', 'web.hosts', 'web.mode', 'worker.imageCanary']);
        expect(scopeAllowed(def('web.mode'), 'github:acme/app')).toBe(true);
        expect(scopeAllowed(def('limits.patchBytes'), 'github:acme/app')).toBe(false);
        expect(scopeAllowed(def('limits.patchBytes'), 'global')).toBe(true);
    });

    it('validates scope names', () => {
        expect(isValidScope('global')).toBe(true);
        expect(isValidScope('github:acme/app')).toBe(true);
        expect(isValidScope('nonsense')).toBe(false);
        expect(isValidScope('github:')).toBe(false);
    });
});

describe('resolution order', () => {
    const mode = def('web.mode');
    it('prefers project, then global, then env, then the default', () => {
        expect(resolveSetting(mode, { projectValue: 'public', globalValue: 'allowlist', envRaw: 'public' })).toEqual({ value: 'public', source: 'project' });
        expect(resolveSetting(mode, { globalValue: 'allowlist', envRaw: 'public' })).toEqual({ value: 'allowlist', source: 'global' });
        expect(resolveSetting(mode, { envRaw: 'public' })).toEqual({ value: 'public', source: 'env' });
        expect(resolveSetting(mode, {})).toEqual({ value: 'off', source: 'default' });
    });

    it('ignores a project value for a global-only setting and a garbage env value', () => {
        expect(resolveSetting(def('limits.patchBytes'), { projectValue: 5000, envRaw: undefined }).source).toBe('default');
        expect(resolveSetting(mode, { envRaw: 'wide-open' })).toEqual({ value: 'off', source: 'default' });
    });
});

describe('environment parsing', () => {
    it('reads each type', () => {
        expect(parseEnvValue(def('agents.explore'), '0')).toBe(false);
        expect(parseEnvValue(def('agents.explore'), 'true')).toBe(true);
        expect(parseEnvValue(def('agents.explore'), 'maybe')).toBeUndefined();
        expect(parseEnvValue(def('limits.maxConcurrent'), '8')).toBe(8);
        expect(parseEnvValue(def('limits.maxConcurrent'), 'many')).toBeUndefined();
        expect(parseEnvValue(def('web.hosts'), 'a.com, b.org,,')).toEqual(['a.com', 'b.org']);
        expect(parseEnvValue(def('web.hosts'), '')).toBeUndefined();
        expect(parseEnvValue(def('agents.autoApprove'), 'budget,web_host')).toEqual(['budget', 'web_host']);
        expect(parseEnvValue(def('web.searchUrl'), undefined)).toBeUndefined();
    });
});

describe('validation', () => {
    it('checks selects against static options', () => {
        expect(validateSetting(def('web.mode'), 'public')).toEqual({ ok: true, value: 'public' });
        expect(validateSetting(def('web.mode'), 'everything').ok).toBe(false);
    });

    it('checks numbers against the range and whole-number rule', () => {
        expect(validateSetting(def('limits.maxConcurrent'), 8)).toEqual({ ok: true, value: 8 });
        const over = validateSetting(def('limits.maxConcurrent'), 500);
        expect(over.ok).toBe(false);
        if (!over.ok) expect(over.message).toContain('between 1 and 100');
        expect(validateSetting(def('limits.maxConcurrent'), 2.5).ok).toBe(false);
        expect(validateSetting(def('agents.maxSteps'), 'lots').ok).toBe(false);
    });

    it('normalises lists and checks items', () => {
        expect(validateSetting(def('web.hosts'), ['Docs.Example.com', 'docs.example.com', ' npmjs.org '])).toEqual({ ok: true, value: ['docs.example.com', 'npmjs.org'] });
        expect(validateSetting(def('web.hosts'), ['not a host']).ok).toBe(false);
        expect(validateSetting(def('agents.requestableSecrets'), ['NPM_TOKEN'])).toEqual({ ok: true, value: ['NPM_TOKEN'] });
        expect(validateSetting(def('agents.requestableSecrets'), ['1-bad']).ok).toBe(false);
    });

    it('checks multiselects, toggles and urls', () => {
        expect(validateSetting(def('agents.autoApprove'), ['budget', 'web_host'])).toEqual({ ok: true, value: ['budget', 'web_host'] });
        expect(validateSetting(def('agents.autoApprove'), ['everything']).ok).toBe(false);
        expect(validateSetting(def('agents.explore'), false)).toEqual({ ok: true, value: false });
        expect(validateSetting(def('agents.explore'), 'no').ok).toBe(false);
        expect(validateSetting(def('web.searchUrl'), 'https://search.example.com/')).toEqual({ ok: true, value: 'https://search.example.com' });
        expect(validateSetting(def('web.searchUrl'), 'ftp://x').ok).toBe(false);
        expect(validateSetting(def('web.searchUrl'), '')).toEqual({ ok: true, value: '' });
    });

    it('checks dynamic selects against what is on offer, only when the list is known', () => {
        expect(validateSetting(def('assistant.provider'), 'openai', ['openai', '9router'])).toEqual({ ok: true, value: 'openai' });
        expect(validateSetting(def('assistant.provider'), 'ghost', ['openai']).ok).toBe(false);
        expect(validateSetting(def('assistant.provider'), 'ghost')).toEqual({ ok: true, value: 'ghost' });
        expect(validateSetting(def('assistant.model'), '', ['a'])).toEqual({ ok: true, value: '' });
    });

    it('refuses a missing value', () => {
        expect(validateSetting(def('web.mode'), undefined).ok).toBe(false);
        expect(validateSetting(def('web.mode'), null).ok).toBe(false);
    });
});

describe('requirements', () => {
    it('is met by on, set or one of the listed values', () => {
        expect(requirementMet({ key: 'x', hint: '' }, true)).toBe(true);
        expect(requirementMet({ key: 'x', hint: '' }, false)).toBe(false);
        expect(requirementMet({ key: 'x', hint: '' }, '')).toBe(false);
        expect(requirementMet({ key: 'x', hint: '' }, 'openai')).toBe(true);
        expect(requirementMet({ key: 'x', in: ['allowlist'], hint: '' }, 'public')).toBe(false);
        expect(requirementMet({ key: 'x', in: ['allowlist'], hint: '' }, 'allowlist')).toBe(true);
    });
});

describe('options shaping', () => {
    it('lists only enabled providers, sorted by name', () => {
        expect(shapeProviderOptions([{ id: 'b', name: 'Beta', enabled: true }, { id: 'a', name: 'Alpha', enabled: true, canChat: false }, { id: 'c', name: 'Off', enabled: false }])).toEqual([
            { value: 'a', label: 'Alpha', hint: 'Cannot hold a conversation' },
            { value: 'b', label: 'Beta' },
        ]);
    });
    it('dedupes models and falls back to the id as label', () => {
        expect(shapeModelOptions([{ id: 'm1', label: 'Model 1' }, { id: 'm1', label: 'dup' }, { id: 'm2', label: '' }, { id: '', label: 'x' }])).toEqual([
            { value: 'm1', label: 'Model 1' },
            { value: 'm2', label: 'm2' },
        ]);
    });
    it('shapes MCP servers and projects', () => {
        expect(shapeMcpOptions([{ name: 'docs', enabled: false }])).toEqual([{ value: 'docs', label: 'docs', hint: 'Disabled' }]);
        expect(shapeProjectOptions([{ platform: 'github', id: 'acme/app', title: 'App', platformName: 'GitHub' }, { platform: '', id: 'orphan', title: 'Orphan' }])).toEqual([{ value: 'github:acme/app', label: 'App', hint: 'GitHub' }]);
    });
});
