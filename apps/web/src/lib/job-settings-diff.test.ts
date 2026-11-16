import { describe, expect, it } from 'vitest';
import { harnessLabel, jobSettings, settingsDifferences, settingsHarnessLabel, settingsProviderLabel } from './job-settings-diff';

const job = (overrides = {}) => ({
    id: 'job-1',
    timeoutSeconds: 900,
    workerRuntime: 'docker',
    agentProvider: 'anthropic',
    agentModel: 'claude',
    validation: null,
    ...overrides,
});

const events = [
    { type: 'agent.provider', payload: { provider: 'openai', model: 'gpt' } },
    { type: 'agent.harness', payload: { document: { key: 'studio', version: 3 } } },
    { type: 'agent.runtime_features', payload: { effort: { stepBudget: 60 } } },
];

describe('job settings', () => {
    it('reads harness, provider and budget from the events the worker wrote', () => {
        const settings = jobSettings(job(), events, { usage: { requests: 41 } });
        expect(settings).toMatchObject({ harness: 'studio', harnessVersion: 3, provider: 'openai', model: 'gpt', stepBudget: 60, stepCount: 41, timeoutSeconds: 900 });
        expect(settingsHarnessLabel(settings)).toBe('studio@v3');
        expect(settingsProviderLabel(settings)).toBe('openai · gpt');
    });

    it('falls back to the job record and says when there is no harness', () => {
        const settings = jobSettings(job({ validation: { maxSteps: 25 } }), [], { toolCount: 7 });
        expect(settings).toMatchObject({ harness: null, provider: 'anthropic', stepBudget: 25, stepCount: 7 });
        expect(settingsHarnessLabel(settings)).toBe('built-in harness');
    });

    it('parses a harness document defensively', () => {
        expect(harnessLabel({ key: ' studio ', version: 2 })).toEqual({ harness: 'studio', harnessVersion: 2 });
        expect(harnessLabel({ key: '', version: -1 })).toEqual({ harness: null, harnessVersion: null });
        expect(harnessLabel(null)).toEqual({ harness: null, harnessVersion: null });
    });
});

describe('settings differences', () => {
    it('calls out a different harness, budget, step count, timeout and runtime once', () => {
        const left = jobSettings(job(), events, { usage: { requests: 41 } });
        const right = jobSettings(job({ id: 'job-2', timeoutSeconds: 1800, workerRuntime: 'kubernetes' }), [
            { type: 'agent.harness', payload: { document: { key: 'studio', version: 4 } } },
            { type: 'agent.runtime_features', payload: { effort: { stepBudget: 90 } } },
        ], { usage: { requests: 12 } });
        const differences = settingsDifferences([left, right]);
        expect(differences.map((difference) => difference.label)).toEqual(['Harness differs', 'Step budget differs', 'Step count differs', 'Timeout differs', 'Worker runtime differs']);
        expect(differences[0]?.detail).toContain('studio@v3');
        expect(differences[1]?.detail).toContain('90 steps');
    });

    it('finds nothing for one job or identical settings', () => {
        const settings = jobSettings(job(), events, { usage: { requests: 2 } });
        expect(settingsDifferences([settings])).toEqual([]);
        expect(settingsDifferences([settings, { ...settings, jobId: 'job-2' }])).toEqual([]);
    });
});
