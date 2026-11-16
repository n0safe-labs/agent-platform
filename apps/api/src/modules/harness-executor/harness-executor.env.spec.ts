import { resolveHarnessCapabilities, harnessSpecSchema } from '@agent-platform/api-contracts';
import { describe, expect, it } from 'vitest';
import { applyHarnessSubagents, harnessEnvOverrides, renderHarnessKnowledge, selectHarnessMcp, selectHarnessSkills } from './harness-executor.env';

const capabilities = (overrides: Record<string, unknown> = {}) =>
    resolveHarnessCapabilities(
        harnessSpecSchema.parse({
            id: 'build',
            name: 'Build',
            version: '1.0.0',
            phases: [{ id: 'work', name: 'Work', prompt: 'Do it.' }],
            completion: { requirePhases: ['work'] },
            ...overrides,
        }),
    );

describe('harness executor env mapping', () => {
    it('keeps every server when the harness names none', () => {
        const available = [{ name: 'platform' }, { name: 'github' }];
        expect(selectHarnessMcp([], available, ['platform'])).toEqual({ servers: available, missing: [] });
    });

    it('narrows to the named servers, always keeping the platform server, and reports the missing ones', () => {
        const available = [{ name: 'platform' }, { name: 'github' }, { name: 'search' }];
        expect(selectHarnessMcp(['github', 'ghost'], available, ['platform'])).toEqual({
            servers: [{ name: 'platform' }, { name: 'github' }],
            missing: ['ghost'],
        });
    });

    it('selects the named skills and reports the missing keys', () => {
        const skills = [{ key: 'base' }, { key: 'release-notes' }, { key: 'unused' }];
        expect(selectHarnessSkills(['release-notes', 'ghost'], skills)).toEqual({ skills: [{ key: 'release-notes' }], missing: ['ghost'] });
        expect(selectHarnessSkills([], skills)).toEqual({ skills, missing: [] });
    });

    it('renders knowledge within the character bound', () => {
        const hits = [{ title: 'Deploys', sourceName: 'Team knowledge', url: 'https://example.test/deploys', snippet: 'Run the deploy twice.' }];
        const text = renderHarnessKnowledge(hits, 400);
        expect(text).toContain('# Knowledge');
        expect(text).toContain('Run the deploy twice.');

        const cut = renderHarnessKnowledge([{ ...hits[0]!, snippet: 'x'.repeat(500) }], 120);
        expect(cut.length).toBeLessThanOrEqual(120);
        expect(cut).toContain('knowledge cut');
        expect(renderHarnessKnowledge([], 400)).toBe('');
    });

    it('lowers but never raises the repository sub-agent policy', () => {
        expect(applyHarnessSubagents({ createSubAgents: true, maxSubAgents: 10 }, { enabled: true, max: 3, roles: [], budget: null })).toMatchObject({
            createSubAgents: true,
            maxSubAgents: 3,
        });
        expect(applyHarnessSubagents({ createSubAgents: true, maxSubAgents: 2 }, { enabled: true, max: 9, roles: [], budget: null })).toMatchObject({
            createSubAgents: true,
            maxSubAgents: 2,
        });
        expect(applyHarnessSubagents({ createSubAgents: true, maxSubAgents: 10 }, { enabled: false, max: 5, roles: [], budget: null })).toMatchObject({
            createSubAgents: false,
            maxSubAgents: 0,
        });
        expect(applyHarnessSubagents({ createSubAgents: false, maxSubAgents: 0 }, { enabled: true, max: 3, roles: [], budget: null })).toMatchObject({
            createSubAgents: false,
            maxSubAgents: 0,
        });
        const untouched = { createSubAgents: true, maxSubAgents: 4 };
        expect(applyHarnessSubagents(untouched, null)).toBe(untouched);
    });

    it('maps the routed model to worker env, omitting fields the harness does not set', () => {
        expect(harnessEnvOverrides(capabilities({ model: { model: 'claude', temperature: 0.3, reasoning: 'high' } }))).toEqual({
            AGENT_MODEL: 'claude',
            AGENT_TEMPERATURE: '0.3',
            AGENT_REASONING_EFFORT: 'high',
        });
        expect(harnessEnvOverrides(capabilities({ model: { provider: 'anthropic' } }))).toEqual({});
        expect(harnessEnvOverrides(capabilities())).toEqual({});
    });
});
