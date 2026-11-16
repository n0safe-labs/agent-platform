import { describe, expect, it } from 'vitest';
import {
    HARNESS_CONFORMANCE_CASES,
    HARNESS_PROMPT_TEMPLATES,
    assignHarnessAb,
    buildHarnessPhasePrompt,
    checkHarnessCapabilities,
    compileHarness,
    diffHarnessSpecs,
    effectiveHarnessTools,
    explorerPrompt,
    harnessAbBucket,
    harnessRuntimeCapabilitySchema,
    harnessSimulationEventSchema,
    harnessSpecSchema,
    implementerPrompt,
    lintHarness,
    mergeHarnessLayers,
    plannerPrompt,
    promptVariableNames,
    provenanceOf,
    publisherPrompt,
    renderHarnessPrompt,
    resolveHarnessVariables,
    reviewerPrompt,
    routeHarnessAb,
    routeHarness,
    runHarnessConformance,
    simulateHarness,
    verifierPrompt,
} from '@agent-platform/api-contracts';
import type { HarnessLayerSpec, HarnessSpec, HarnessSpecInput } from '@agent-platform/api-contracts';

function parseSpec(input: HarnessSpecInput): HarnessSpec {
    return harnessSpecSchema.parse(input);
}

function baseSpec(): HarnessSpec {
    return parseSpec({
        id: 'engineer',
        name: 'Engineer',
        version: '1.0.0',
        description: 'base harness',
        variables: [{ name: 'task', type: 'string', required: true }],
        phases: [
            {
                id: 'plan',
                name: 'Plan',
                role: 'planner',
                prompt: 'Plan {{task}}',
                tools: { allow: ['read', 'search'] },
                budgets: { maxSteps: 5, maxMinutes: 2, maxTokens: 1000 },
            },
            {
                id: 'implement',
                name: 'Implement',
                role: 'implementer',
                prompt: 'Do {{task}}',
                tools: { allow: ['read', 'edit'] },
                requires: ['plan'],
                budgets: { maxSteps: 10 },
            },
        ],
        completion: { requirePhases: ['implement'], criteria: ['tests pass'], verifyCommand: 'bun test' },
        tools: { allow: ['read', 'search', 'edit'] },
        maxSteps: 20,
    });
}

const TOOLS = ['read', 'search', 'list', 'write', 'edit', 'shell', 'git_push'];

describe('harness spec schema', () => {
    it('applies defaults to a minimal spec', () => {
        const spec = parseSpec({ id: 'min', name: 'Minimal', version: '1.2.3' });
        expect(spec.phases).toEqual([]);
        expect(spec.tools).toEqual({ allow: [], deny: [], approval: [] });
        expect(spec.maxSteps).toBe(0);
        expect(spec.metadata).toEqual({});
        expect(spec.completion).toEqual({ requirePhases: [], requireOutputs: [], criteria: [], verifyCommand: '' });
    });

    it('applies phase defaults', () => {
        const spec = parseSpec({
            id: 'p',
            name: 'P',
            version: '1.0.0',
            phases: [{ id: 'work', name: 'Work' }],
        });
        const phase = spec.phases[0]!;
        expect(phase.role).toBe('custom');
        expect(phase.prompt).toBe('');
        expect(phase.approval).toBe('none');
        expect(phase.budgets).toEqual({ maxSteps: 0, maxMinutes: 0, maxTokens: 0, maxCostUsd: 0 });
        expect(phase.outputContract).toEqual({ format: 'text', fields: [], schema: '' });
        expect(phase.triggers).toEqual([]);
    });

    it('rejects a bad version, a bad variable name and an unknown output format', () => {
        expect(() => parseSpec({ id: 'x', name: 'X', version: '1.0' })).toThrow();
        expect(() =>
            parseSpec({
                id: 'x',
                name: 'X',
                version: '1.0.0',
                variables: [{ name: 'not valid', type: 'string' }],
            }),
        ).toThrow();
        expect(() =>
            parseSpec({
                id: 'x',
                name: 'X',
                version: '1.0.0',
                phases: [{ id: 'w', name: 'W', outputContract: { format: 'xml' as never } }],
            }),
        ).toThrow();
    });
});

describe('layer inheritance', () => {
    const layers: HarnessLayerSpec[] = [
        {
            layer: 'repository',
            spec: { phases: [{ id: 'implement', prompt: 'repo prompt' }] },
        },
        {
            layer: 'org',
            spec: {
                id: 'layered',
                name: 'Layered',
                version: '1.0.0',
                requiredCapabilities: ['sandbox'],
                variables: [{ name: 'task', type: 'string', required: true }],
                phases: [
                    {
                        id: 'implement',
                        name: 'Implement',
                        prompt: 'org {{task}}',
                        tools: { allow: ['read', 'edit'] },
                        budgets: { maxSteps: 10 },
                    },
                ],
                tools: { allow: ['read'] },
                completion: { requirePhases: ['implement'], criteria: ['done'] },
            },
        },
        {
            layer: 'project',
            spec: {
                requiredCapabilities: ['streaming'],
                variables: [{ name: 'task', default: 'fix it' }],
                phases: [
                    {
                        id: 'implement',
                        tools: { allow: ['write'], deny: ['shell'] },
                        budgets: { maxMinutes: 5 },
                    },
                ],
            },
        },
    ];

    it('merges in org < project < repository precedence regardless of input order', () => {
        const merged = mergeHarnessLayers(layers);
        expect(merged.layers.map((layer) => layer.layer)).toEqual(['org', 'project', 'repository']);
        expect(merged.spec.id).toBe('layered');
        expect(merged.spec.requiredCapabilities).toEqual(['sandbox', 'streaming']);
    });

    it('merges phases by id: prompt override, tools union, budgets override, deny union', () => {
        const phase = mergeHarnessLayers(layers).spec.phases[0]!;
        expect(phase.prompt).toBe('repo prompt');
        expect(phase.name).toBe('Implement');
        expect(phase.tools.allow).toEqual(['read', 'edit', 'write']);
        expect(phase.tools.deny).toEqual(['shell']);
        expect(phase.budgets).toEqual({ maxSteps: 10, maxMinutes: 5, maxTokens: 0, maxCostUsd: 0 });
    });

    it('merges variables by name, later layers overriding fields only', () => {
        const merged = mergeHarnessLayers(layers);
        expect(merged.spec.variables).toHaveLength(1);
        expect(merged.spec.variables[0]).toMatchObject({ name: 'task', type: 'string', required: true, default: 'fix it' });
    });

    it('records provenance for each effective value', () => {
        const { provenance } = mergeHarnessLayers(layers);
        expect(provenanceOf(provenance, 'id')).toBe('org');
        expect(provenanceOf(provenance, 'phases.implement.prompt')).toBe('repository');
        expect(provenanceOf(provenance, 'phases.implement.budgets.maxSteps')).toBe('org');
        expect(provenanceOf(provenance, 'phases.implement.budgets.maxMinutes')).toBe('project');
        expect(provenanceOf(provenance, 'phases.implement.tools.allow.write')).toBe('project');
        expect(provenanceOf(provenance, 'phases.implement.tools.deny.shell')).toBe('project');
        expect(provenanceOf(provenance, 'variables.task.default')).toBe('project');
        expect(provenanceOf(provenance, 'requiredCapabilities.streaming')).toBe('project');
        expect(provenanceOf(provenance, 'phases.missing.prompt')).toBeNull();
    });

    it('unions completion requirements', () => {
        const merged = mergeHarnessLayers([
            { layer: 'org', spec: { id: 'c', name: 'C', version: '1.0.0', completion: { criteria: ['one'] } } },
            { layer: 'project', spec: { completion: { criteria: ['two'], verifyCommand: 'bun test' } } },
        ]);
        expect(merged.spec.completion.criteria).toEqual(['one', 'two']);
        expect(merged.spec.completion.verifyCommand).toBe('bun test');
    });

    it('refuses an empty layer list', () => {
        expect(() => mergeHarnessLayers([])).toThrow(/at least one/);
    });
});

describe('variables', () => {
    it('uses defaults, coerces numbers and booleans, and skips optional values', () => {
        const resolved = resolveHarnessVariables(
            [
                { name: 'task', type: 'string', required: true, default: null, options: [], description: '' },
                { name: 'count', type: 'number', required: false, default: '3', options: [], description: '' },
                { name: 'dry', type: 'boolean', required: false, default: null, options: [], description: '' },
                { name: 'mode', type: 'enum', required: false, default: 'safe', options: ['safe', 'fast'], description: '' },
            ],
            { dry: 'true' },
        );
        expect(resolved.missing).toEqual([{ name: 'task', reason: 'required variable has no value and no default' }]);
        expect(resolved.invalid).toEqual([]);
        expect(resolved.values).toEqual({ count: 3, dry: true, mode: 'safe' });
    });

    it('reports type and enum failures', () => {
        const resolved = resolveHarnessVariables(
            [
                { name: 'count', type: 'number', required: false, default: null, options: [], description: '' },
                { name: 'mode', type: 'enum', required: false, default: null, options: ['safe'], description: '' },
                { name: 'empty', type: 'enum', required: false, default: null, options: [], description: '' },
            ],
            { count: 'many', mode: 'fast', empty: 'x' },
        );
        expect(resolved.invalid.map((issue) => issue.name)).toEqual(['count', 'mode', 'empty']);
        expect(resolved.invalid[0]!.reason).toContain('expected a number');
    });

    it('renders placeholders, with and without spaces, and reports unresolved names', () => {
        const rendered = renderHarnessPrompt('Do {{ task }} and {{count}} then {{missing}}.', { task: 'a', count: 2 });
        expect(rendered.text).toBe('Do a and 2 then {{missing}}.');
        expect(rendered.missing).toEqual(['missing']);
    });

    it('lists placeholder names in first-appearance order once', () => {
        expect(promptVariableNames('{{a}} {{b}} {{ a }}')).toEqual(['a', 'b']);
    });
});

describe('compile', () => {
    it('renders prompts, tool allowlists, budgets and completion checks', () => {
        const compiled = compileHarness(baseSpec(), { task: 'fix login' });
        expect(compiled.ok).toBe(true);
        expect(compiled.variables).toEqual({ task: 'fix login' });
        expect(compiled.phases).toHaveLength(2);
        expect(compiled.phases[0]!.prompt).toBe('Plan fix login');
        expect(compiled.phases[0]!.toolAllowlist).toEqual(['read', 'search']);
        expect(compiled.phases[0]!.budgets.maxSteps).toBe(5);
        expect(compiled.completionChecks.map((check) => check.kind)).toEqual(['phase', 'criterion', 'command']);
        expect(compiled.systemPrompt).toContain('# Harness: Engineer (engineer v1.0.0)');
        expect(compiled.systemPrompt).toContain('Plan fix login');
        expect(compiled.preview).toContain('Harness: Engineer');
        expect(compiled.preview).toContain('plan [planner]');
        expect(compiled.preview).toContain('steps: 5');
    });

    it('subtracts both denylists from the phase allowlist', () => {
        const spec = parseSpec({
            id: 'deny',
            name: 'Deny',
            version: '1.0.0',
            tools: { allow: ['read', 'shell'], deny: ['shell'] },
            phases: [{ id: 'w', name: 'W', prompt: 'w', tools: { allow: ['read', 'shell'], deny: ['read'] } }],
            completion: { requirePhases: ['w'], criteria: ['done'] },
        });
        expect(compileHarness(spec).phases[0]!.toolAllowlist).toEqual([]);
    });

    it('reports a missing required variable', () => {
        const compiled = compileHarness(baseSpec());
        expect(compiled.ok).toBe(false);
        expect(compiled.missingVariables.map((issue) => issue.name)).toEqual(['task']);
        expect(compiled.diagnostics.some((diagnostic) => diagnostic.kind === 'missing')).toBe(true);
    });

    it('reports an invalid supplied value', () => {
        const spec = parseSpec({
            id: 'typed',
            name: 'Typed',
            version: '1.0.0',
            variables: [{ name: 'count', type: 'number', required: true }],
            phases: [{ id: 'w', name: 'W', prompt: 'repeat {{count}}' }],
            completion: { requirePhases: ['w'], criteria: ['done'] },
        });
        const compiled = compileHarness(spec, { count: 'many' });
        expect(compiled.ok).toBe(false);
        expect(compiled.invalidVariables[0]!.name).toBe('count');
    });

    it('reports undeclared placeholders with the phase that used them', () => {
        const spec = parseSpec({
            id: 'typo',
            name: 'Typo',
            version: '1.0.0',
            phases: [{ id: 'w', name: 'W', prompt: 'do {{mystery}}' }],
            completion: { requirePhases: ['w'], criteria: ['done'] },
        });
        const compiled = compileHarness(spec);
        expect(compiled.ok).toBe(false);
        expect(compiled.diagnostics).toContainEqual(
            expect.objectContaining({ kind: 'unresolved_placeholder', name: 'mystery', phaseId: 'w' }),
        );
    });

    it('aggregates budgets, capping steps at the harness cap', () => {
        const compiled = compileHarness(baseSpec(), { task: 'x' });
        expect(compiled.budgets).toEqual({ maxSteps: 20, maxMinutes: 2, maxTokens: 1000, maxCostUsd: 0 });
        expect(compiled.toolAllowlist).toEqual(['read', 'search', 'edit']);
    });
});

describe('lint', () => {
    it('accepts a clean spec', () => {
        const result = lintHarness(baseSpec(), { knownTools: TOOLS });
        expect(result.ok).toBe(true);
        expect(result.errors).toEqual([]);
    });

    it('flags duplicate phase ids', () => {
        const spec = parseSpec({
            id: 'd',
            name: 'D',
            version: '1.0.0',
            phases: [
                { id: 'same', name: 'One', prompt: 'one' },
                { id: 'same', name: 'Two', prompt: 'two' },
            ],
            completion: { requirePhases: ['same'] },
        });
        expect(lintHarness(spec).issues.some((issue) => issue.code === 'duplicate_phase_id')).toBe(true);
    });

    it('flags unreachable phases and requires cycles', () => {
        const spec = parseSpec({
            id: 'cycle',
            name: 'Cycle',
            version: '1.0.0',
            phases: [
                { id: 'a', name: 'A', prompt: 'a', requires: ['b'] },
                { id: 'b', name: 'B', prompt: 'b', requires: ['a'] },
            ],
            completion: { requirePhases: ['a'] },
        });
        const result = lintHarness(spec);
        expect(result.errors.filter((issue) => issue.code === 'unreachable_phase')).toHaveLength(2);
    });

    it('flags an unknown requires target', () => {
        const spec = parseSpec({
            id: 'missing-ref',
            name: 'Missing ref',
            version: '1.0.0',
            phases: [{ id: 'a', name: 'A', prompt: 'a', requires: ['ghost'] }],
            completion: { requirePhases: ['a'] },
        });
        expect(lintHarness(spec).issues.some((issue) => issue.code === 'missing_phase_reference')).toBe(true);
    });

    it('flags a missing completion contract and unknown completion phases', () => {
        const spec = parseSpec({
            id: 'c',
            name: 'C',
            version: '1.0.0',
            phases: [{ id: 'a', name: 'A', prompt: 'a' }],
        });
        expect(lintHarness(spec).issues.some((issue) => issue.code === 'missing_completion_contract')).toBe(true);

        const wrong = parseSpec({
            id: 'c2',
            name: 'C2',
            version: '1.0.0',
            phases: [{ id: 'a', name: 'A', prompt: 'a' }],
            completion: { requirePhases: ['ghost'] },
        });
        expect(lintHarness(wrong).issues.some((issue) => issue.code === 'missing_phase_reference')).toBe(true);
    });

    it('flags unsafe write grants for read-only roles', () => {
        const spec = parseSpec({
            id: 'u',
            name: 'U',
            version: '1.0.0',
            phases: [
                { id: 'r', name: 'R', role: 'reviewer', prompt: 'review', tools: { allow: ['read', 'write'] } },
                { id: 'v', name: 'V', role: 'verifier', prompt: 'verify', tools: { allow: ['shell'] } },
            ],
            completion: { requirePhases: ['r', 'v'], criteria: ['done'] },
        });
        const result = lintHarness(spec);
        expect(result.errors.filter((issue) => issue.code === 'unsafe_tool_grant')).toHaveLength(2);
    });

    it('flags unknown tools only when a known tool set is supplied', () => {
        const spec = parseSpec({
            id: 't',
            name: 'T',
            version: '1.0.0',
            phases: [{ id: 'a', name: 'A', prompt: 'a', tools: { allow: ['teleport'] } }],
            completion: { requirePhases: ['a'], criteria: ['done'] },
        });
        expect(lintHarness(spec).issues.some((issue) => issue.code === 'unknown_tool')).toBe(false);
        expect(lintHarness(spec, { knownTools: TOOLS }).issues.some((issue) => issue.code === 'unknown_tool')).toBe(true);
    });

    it('flags missing prompts', () => {
        const spec = parseSpec({
            id: 'p',
            name: 'P',
            version: '1.0.0',
            phases: [{ id: 'a', name: 'A', prompt: '   ' }],
            completion: { requirePhases: ['a'], criteria: ['done'] },
        });
        expect(lintHarness(spec).issues.some((issue) => issue.code === 'missing_prompt')).toBe(true);
    });

    it('flags a phase budget above the harness cap and a total above it', () => {
        const spec = parseSpec({
            id: 'b',
            name: 'B',
            version: '1.0.0',
            maxSteps: 5,
            phases: [
                { id: 'a', name: 'A', prompt: 'a', budgets: { maxSteps: 20 } },
                { id: 'c', name: 'C', prompt: 'c', budgets: { maxSteps: 4 } },
            ],
            completion: { requirePhases: ['a', 'c'], criteria: ['done'] },
        });
        const result = lintHarness(spec);
        expect(result.errors.some((issue) => issue.code === 'budget_conflict')).toBe(true);
        expect(result.warnings.some((issue) => issue.code === 'budget_conflict')).toBe(true);
    });

    it('flags unresolved variables: undeclared, duplicate, empty enum and a required default-less warning', () => {
        const spec = parseSpec({
            id: 'v',
            name: 'V',
            version: '1.0.0',
            variables: [
                { name: 'task', type: 'string', required: true },
                { name: 'task', type: 'string' },
                { name: 'mode', type: 'enum', options: [] },
                { name: 'pick', type: 'enum', default: 'z', options: ['a', 'b'] },
            ],
            phases: [{ id: 'a', name: 'A', prompt: 'do {{mystery}} {{task}}' }],
            completion: { requirePhases: ['a'], criteria: ['done'] },
        });
        const result = lintHarness(spec);
        const unresolved = result.issues.filter((issue) => issue.code === 'unresolved_variable');
        expect(unresolved.some((issue) => issue.message.includes('declared more than once'))).toBe(true);
        expect(unresolved.some((issue) => issue.message.includes('declares no options'))).toBe(true);
        expect(unresolved.some((issue) => issue.message.includes('not one of'))).toBe(true);
        expect(unresolved.some((issue) => issue.message.includes('undeclared variable'))).toBe(true);
        expect(unresolved.some((issue) => issue.severity === 'warning' && issue.message.includes('must be supplied'))).toBe(true);
        expect(result.ok).toBe(false);
    });
});

describe('simulate', () => {
    function triggeredSpec(): HarnessSpec {
        return parseSpec({
            id: 'sim',
            name: 'Sim',
            version: '2.0.0',
            maxSteps: 50,
            phases: [
                { id: 'triage', name: 'Triage', prompt: 'triage', budgets: { maxSteps: 2, maxMinutes: 1 } },
                {
                    id: 'review',
                    name: 'Review',
                    role: 'reviewer',
                    prompt: 'review',
                    triggers: ['pull_request'],
                    tools: { allow: ['read'] },
                    budgets: { maxSteps: 3, maxMinutes: 2, maxTokens: 1000 },
                    approval: 'before',
                },
                {
                    id: 'publish',
                    name: 'Publish',
                    role: 'publisher',
                    prompt: 'publish',
                    triggers: ['pull_request'],
                    requires: ['review'],
                    budgets: { maxSteps: 1, maxMinutes: 1 },
                    approval: 'after',
                },
            ],
            completion: { requirePhases: ['triage'], criteria: ['done'] },
        });
    }

    it('selects phases by event and pulls in prerequisites', () => {
        const simulation = simulateHarness(triggeredSpec(), { kind: 'pull_request' });
        expect(simulation.ok).toBe(true);
        expect(simulation.plan.map((phase) => phase.phaseId)).toEqual(['triage', 'review', 'publish']);
        expect(simulation.toolAllowlist).toEqual(['read']);
        expect(simulation.approvals).toEqual([
            expect.objectContaining({ phaseId: 'review', when: 'before' }),
            expect.objectContaining({ phaseId: 'publish', when: 'after' }),
        ]);
    });

    it('skips a triggered phase that the event does not match', () => {
        const simulation = simulateHarness(triggeredSpec(), { kind: 'issue' });
        expect(simulation.plan.map((phase) => phase.phaseId)).toEqual(['triage']);
        expect(simulation.approvals).toEqual([]);
    });

    it('estimates steps, minutes, tokens and cost from the budgets', () => {
        const simulation = simulateHarness(triggeredSpec(), { kind: 'pull_request' }, { secondsPerStep: 30 });
        expect(simulation.budgets).toEqual({ maxSteps: 50, maxMinutes: 4, maxTokens: 1000, maxCostUsd: 0 });
        expect(simulation.estimate.steps).toBe(50);
        expect(simulation.estimate.minutes).toBe(25);
        expect(simulation.estimate.tokens).toBe(1000);
        expect(simulation.estimate.costUsd).toBeCloseTo(0.003);
    });

    it('prefers an explicit cost budget over the token price', () => {
        const spec = parseSpec({
            id: 'cost',
            name: 'Cost',
            version: '1.0.0',
            phases: [{ id: 'w', name: 'W', prompt: 'w', budgets: { maxSteps: 1, maxCostUsd: 1.5 } }],
            completion: { requirePhases: ['w'], criteria: ['done'] },
        });
        expect(simulateHarness(spec, { kind: 'manual' }).estimate.costUsd).toBe(1.5);
    });

    it('reports no matching phase', () => {
        const spec = parseSpec({
            id: 'none',
            name: 'None',
            version: '1.0.0',
            phases: [{ id: 'w', name: 'W', prompt: 'w', triggers: ['schedule'] }],
            completion: { requirePhases: ['w'], criteria: ['done'] },
        });
        const simulation = simulateHarness(spec, { kind: 'manual' });
        expect(simulation.ok).toBe(false);
        expect(simulation.diagnostics[0]).toContain('no phase matches');
    });

    it('fills event defaults', () => {
        expect(harnessSimulationEventSchema.parse({ kind: 'issue' })).toEqual({
            kind: 'issue',
            labels: [],
            files: [],
            risk: 'low',
        });
    });
});

describe('capabilities', () => {
    it('satisfies feature, tool and provider requirements', () => {
        const check = checkHarnessCapabilities(
            ['streaming', 'feature:sandbox', 'tool:read_file', 'provider:claude'],
            { name: 'worker', features: ['streaming', 'sandbox'], tools: ['read_file'], providers: ['claude'] },
        );
        expect(check.ok).toBe(true);
        expect(check.satisfied).toHaveLength(4);
        expect(check.missing).toEqual([]);
    });

    it('returns missing capabilities with reasons', () => {
        const check = checkHarnessCapabilities(['sandbox', 'tool:shell', 'provider:codex'], { name: 'tiny' });
        expect(check.ok).toBe(false);
        expect(check.missing.map((entry) => entry.kind)).toEqual(['feature', 'tool', 'provider']);
        expect(check.missing[0]!.reason).toBe('runtime "tiny" does not declare feature "sandbox"');
        expect(check.missing[1]!.reason).toBe('runtime "tiny" does not expose tool "shell"');
        expect(check.missing[2]!.reason).toBe('runtime "tiny" does not support provider "codex"');
    });

    it('defaults a bare runtime capability object', () => {
        expect(harnessRuntimeCapabilitySchema.parse({})).toEqual({
            name: 'runtime',
            version: '1.0.0',
            features: [],
            tools: [],
            providers: [],
        });
    });
});

describe('A/B routing', () => {
    it('is stable for the same job id', () => {
        expect(routeHarnessAb('job-123', 50)).toBe(routeHarnessAb('job-123', 50));
        expect(harnessAbBucket('job-123')).toBe(harnessAbBucket('job-123'));
    });

    it('routes 0% to a and 100% to b', () => {
        for (const jobId of ['a', 'b', 'job-1', 'job-2']) {
            expect(routeHarnessAb(jobId, 0)).toBe('a');
            expect(routeHarnessAb(jobId, 100)).toBe('b');
        }
    });

    it('clamps percentages and matches the bucket', () => {
        expect(routeHarnessAb('x', -5)).toBe('a');
        expect(routeHarnessAb('x', 150)).toBe('b');
        const bucket = harnessAbBucket('x');
        expect(routeHarnessAb('x', bucket)).toBe('a');
        expect(routeHarnessAb('x', bucket + 1)).toBe('b');
    });

    it('assigns the same values the bucket and route report', () => {
        const assignment = assignHarnessAb('job-42', 25);
        expect(assignment.bucket).toBe(harnessAbBucket('job-42'));
        expect(assignment.variant).toBe(routeHarnessAb('job-42', 25));
    });

    it('routes a spec by its metadata percentage, defaulting to 50', () => {
        const spec = parseSpec({ id: 'ab', name: 'AB', version: '1.0.0', metadata: { abPercentage: 100 } });
        expect(routeHarness(spec, 'job-1')).toBe('b');
        const unset = parseSpec({ id: 'ab2', name: 'AB2', version: '1.0.0' });
        expect(routeHarness(unset, 'job-1')).toBe(routeHarnessAb('job-1', 50));
    });

    it('splits a population near the requested percentage', () => {
        const ids = Array.from({ length: 1000 }, (_, index) => `job-${index}`);
        const b = ids.filter((id) => routeHarnessAb(id, 30) === 'b').length;
        expect(b).toBeGreaterThan(220);
        expect(b).toBeLessThan(380);
    });
});

describe('version diff', () => {
    it('reports identical specs', () => {
        const diff = diffHarnessSpecs(baseSpec(), baseSpec());
        expect(diff.identical).toBe(true);
        expect(diff.addedPhases).toEqual([]);
        expect(diff.changedPhases).toEqual([]);
    });

    it('reports added, removed and changed phases, prompts and budgets', () => {
        const before = baseSpec();
        const after = parseSpec({
            ...before,
            version: '1.1.0',
            phases: [
                { ...before.phases[0]!, prompt: 'Plan {{task}} carefully' },
                { ...before.phases[1]!, budgets: { maxSteps: 12 } },
                { id: 'publish', name: 'Publish', role: 'publisher', prompt: 'ship' },
            ],
            completion: { requirePhases: ['implement', 'publish'], criteria: ['tests pass', 'pr opened'] },
        });
        const diff = diffHarnessSpecs(before, after);
        expect(diff.identical).toBe(false);
        expect(diff.from.version).toBe('1.0.0');
        expect(diff.to.version).toBe('1.1.0');
        expect(diff.changedFields).toEqual(['version', 'completion']);
        expect(diff.addedPhases).toEqual(['publish']);
        expect(diff.removedPhases).toEqual([]);
        expect(diff.changedPhases).toContainEqual({ id: 'plan', changes: ['prompt'] });
        expect(diff.changedPhases).toContainEqual({ id: 'implement', changes: ['budgets'] });
        expect(diff.prompts).toEqual([
            { phaseId: 'plan', before: 'Plan {{task}}', after: 'Plan {{task}} carefully' },
        ]);
        expect(diff.budgets).toContainEqual({ scope: 'phase:implement', field: 'maxSteps', before: 10, after: 12 });
    });

    it('reports removed phases, tool changes and variable changes', () => {
        const before = baseSpec();
        const after = parseSpec({
            ...before,
            maxSteps: 30,
            phases: before.phases.slice(0, 1),
            completion: { requirePhases: ['plan'], criteria: ['plan exists'] },
            tools: { allow: ['read'], deny: ['shell'] },
            variables: [{ name: 'task', type: 'string', required: false }],
        });
        const diff = diffHarnessSpecs(before, after);
        expect(diff.removedPhases).toEqual(['implement']);
        expect(diff.tools).toEqual({
            added: [],
            removed: ['search', 'edit'],
            deniedAdded: ['shell'],
            deniedRemoved: [],
        });
        expect(diff.variables).toEqual({ added: [], removed: [], changed: ['task'] });
        expect(diff.budgets).toContainEqual({ scope: 'harness', field: 'maxSteps', before: 20, after: 30 });
    });
});

describe('effective tools', () => {
    it('falls back to the harness allowlist and subtracts both denylists', () => {
        const spec = parseSpec({
            id: 'eff',
            name: 'Eff',
            version: '1.0.0',
            tools: { allow: ['read', 'search', 'shell'], deny: ['search'] },
            phases: [
                { id: 'a', name: 'A', prompt: 'a' },
                { id: 'b', name: 'B', prompt: 'b', tools: { allow: ['read', 'write'], deny: ['write'] } },
            ],
            completion: { requirePhases: ['a'], criteria: ['done'] },
        });
        expect(effectiveHarnessTools(spec, spec.phases[0]!)).toEqual(['read', 'shell']);
        expect(effectiveHarnessTools(spec, spec.phases[1]!)).toEqual(['read']);
    });
});

describe('phase prompt helpers', () => {
    it('ships a template for every role', () => {
        expect(plannerPrompt()).toBe(HARNESS_PROMPT_TEMPLATES.planner);
        expect(explorerPrompt()).toBe(HARNESS_PROMPT_TEMPLATES.explorer);
        expect(implementerPrompt()).toBe(HARNESS_PROMPT_TEMPLATES.implementer);
        expect(verifierPrompt()).toBe(HARNESS_PROMPT_TEMPLATES.verifier);
        expect(reviewerPrompt()).toBe(HARNESS_PROMPT_TEMPLATES.reviewer);
        expect(publisherPrompt()).toBe(HARNESS_PROMPT_TEMPLATES.publisher);
        expect(Object.keys(HARNESS_PROMPT_TEMPLATES)).toHaveLength(6);
    });

    it('keeps the task placeholder and renders it', () => {
        expect(plannerPrompt()).toContain('{{task}}');
        const rendered = buildHarnessPhasePrompt('implementer', { task: 'fix login', constraints: 'no new deps' });
        expect(rendered.prompt).toContain('fix login');
        expect(rendered.prompt).toContain('no new deps');
        expect(rendered.missing).toEqual([]);
    });

    it('reports missing variables and supports a custom template', () => {
        const rendered = buildHarnessPhasePrompt('reviewer', {});
        expect(rendered.missing).toEqual(['task', 'constraints']);
        const custom = buildHarnessPhasePrompt('custom', { thing: 'x' }, 'Do {{thing}}');
        expect(custom.prompt).toBe('Do x');
    });
});

describe('conformance suite', () => {
    it('passes every standard case', () => {
        const results = runHarnessConformance();
        expect(results).toHaveLength(HARNESS_CONFORMANCE_CASES.length);
        for (const result of results) {
            expect(result.failures, `${result.name}: ${result.failures.join('; ')}`).toEqual([]);
            expect(result.passed).toBe(true);
        }
    });

    it('reports a failing expectation', () => {
        const [result] = runHarnessConformance([
            {
                name: 'deliberately wrong',
                spec: {
                    id: 'wrong',
                    name: 'Wrong',
                    version: '1.0.0',
                    phases: [{ id: 'w', name: 'W', prompt: 'w' }],
                    completion: { requirePhases: ['w'], criteria: ['done'] },
                },
                expect: { compileOk: false, lintOk: false, phaseIds: ['nope'] },
            },
        ]);
        expect(result!.passed).toBe(false);
        expect(result!.failures).toHaveLength(3);
    });
});
