import { compileHarness, harnessSpecSchema, lintHarness, mergeHarnessLayers, resolveHarnessCapabilities, simulateHarness, type HarnessSpec } from '@agent-platform/api-contracts';
import { describe, expect, it } from 'vitest';

function spec(overrides: Record<string, unknown> = {}): HarnessSpec {
    return harnessSpecSchema.parse({
        id: 'build',
        name: 'Build',
        version: '1.0.0',
        phases: [{ id: 'work', name: 'Work', role: 'implementer', prompt: 'Do the task.' }],
        completion: { requirePhases: ['work'], criteria: ['done'] },
        ...overrides,
    });
}

describe('harness capabilities', () => {
    it('resolves the five capabilities and renders them in the compiled prompt', () => {
        const compiled = compileHarness(
            spec({
                mcp: ['github', 'search'],
                skills: ['release-notes'],
                knowledge: { sources: ['Team knowledge'], query: 'deploy', maxChars: 4000 },
                subagents: { enabled: true, max: 2, roles: ['issue_solver'], budget: { maxSteps: 8, maxMinutes: 5 } },
                model: { provider: 'anthropic', model: 'claude', temperature: 0.2, reasoning: 'high' },
            }),
        );

        expect(compiled.capabilities).toEqual({
            mcp: ['github', 'search'],
            skills: ['release-notes'],
            knowledge: { sources: ['Team knowledge'], query: 'deploy', maxChars: 4000 },
            subagents: { enabled: true, max: 2, roles: ['issue_solver'], budget: { maxSteps: 8, maxMinutes: 5 } },
            model: { provider: 'anthropic', model: 'claude', temperature: 0.2, reasoning: 'high' },
        });
        expect(compiled.systemPrompt).toContain('## Runtime capabilities');
        expect(compiled.systemPrompt).toContain('MCP servers: github, search');
        expect(compiled.systemPrompt).toContain('Skills: release-notes');
        expect(compiled.systemPrompt).toContain('Knowledge: query "deploy"');
        expect(compiled.systemPrompt).toContain('Sub-agents: at most 2');
        expect(compiled.preview).toContain('Model: provider anthropic, model claude, temperature 0.2, reasoning high');
    });

    it('keeps absent capabilities out of the prompt and resolves to nulls', () => {
        const compiled = compileHarness(spec());

        expect(compiled.capabilities).toEqual({ mcp: [], skills: [], knowledge: null, subagents: null, model: null });
        expect(compiled.systemPrompt).not.toContain('## Runtime capabilities');
    });

    it('merges capability layers: lists union, scalars and groups override', () => {
        const merged = mergeHarnessLayers([
            {
                layer: 'org',
                spec: {
                    mcp: ['github'],
                    skills: ['base'],
                    knowledge: { sources: ['Team knowledge'], maxChars: 2000 },
                    subagents: { max: 4, roles: ['issue_solver'] },
                    model: { provider: 'anthropic', temperature: 0.1 },
                },
            },
            {
                layer: 'project',
                spec: {
                    mcp: ['search'],
                    skills: ['release-notes'],
                    knowledge: { query: 'deploy' },
                    subagents: { max: 2, roles: ['code_reviewer'], budget: { maxMinutes: 5 } },
                    model: { model: 'claude' },
                },
            },
        ]);

        expect(resolveHarnessCapabilities(merged.spec)).toEqual({
            mcp: ['github', 'search'],
            skills: ['base', 'release-notes'],
            knowledge: { sources: ['Team knowledge'], query: 'deploy', maxChars: 2000 },
            subagents: { enabled: true, max: 2, roles: ['issue_solver', 'code_reviewer'], budget: { maxSteps: 0, maxMinutes: 5 } },
            model: { provider: 'anthropic', model: 'claude', temperature: 0.1, reasoning: null },
        });
        expect(merged.provenance['mcp.search']).toBe('project');
        expect(merged.provenance['model.model']).toBe('project');
        expect(merged.provenance['knowledge.query']).toBe('project');
    });

    it('lints unknown servers, skills, sources, roles and providers', () => {
        const report = lintHarness(
            spec({
                mcp: ['ghost-mcp'],
                skills: ['ghost-skill'],
                knowledge: { sources: ['ghost-source'] },
                subagents: { enabled: true, max: 3, roles: ['ghost-role'] },
                model: { provider: 'ghost-provider' },
            }),
            {
                knownMcpServers: ['github'],
                knownSkills: ['release-notes'],
                knownKnowledgeSources: ['Team knowledge'],
                knownProviders: ['anthropic'],
                knownSubagentRoles: ['issue_solver'],
            },
        );

        const codes = report.issues.map((issue) => issue.code);
        expect(codes).toEqual(expect.arrayContaining(['unknown_mcp_server', 'unknown_skill', 'unknown_knowledge_source', 'unknown_subagent_role', 'invalid_model']));
        expect(report.capabilities.mcp).toEqual(['ghost-mcp']);
        expect(report.ok).toBe(false);
    });

    it('lints an out-of-range temperature and a disabled sub-agent cap', () => {
        const invalid = { ...spec(), model: { temperature: 3 }, subagents: { enabled: false, max: 2, roles: [] } } as unknown as HarnessSpec;
        const report = lintHarness(invalid);

        expect(report.errors.some((issue) => issue.code === 'invalid_model' && issue.message.includes('0..2'))).toBe(true);
        expect(report.warnings.some((issue) => issue.code === 'invalid_subagents')).toBe(true);
    });

    it('exposes resolved capabilities from a simulation', () => {
        const simulation = simulateHarness(spec({ mcp: ['github'], model: { reasoning: 'low' } }), { kind: 'issue' });
        expect(simulation.capabilities).toMatchObject({ mcp: ['github'], model: { reasoning: 'low' } });
    });
});
