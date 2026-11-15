import { describe, expect, it } from 'vitest';
import { capabilities, compile, lint, parseHarness, parseWorkflow, planWf, route, simulate, simulateWf, validateWf } from '@/components/studio/specs';
import { normalizeIssues } from './studio';

/** The shape a new document starts from; if the library tightens its schema, this test says so before a user does. */
const harness = {
    id: 'harness',
    name: 'Harness',
    version: '1.0.0',
    description: '',
    requiredCapabilities: ['shell'],
    variables: [{ name: 'target', type: 'string', required: true, default: null, options: [], description: '' }],
    phases: [{
        id: 'work', name: 'Work', role: 'implementer', prompt: 'Work on {{target}}', triggers: [], requires: [],
        tools: { allow: ['shell'], deny: [] },
        budgets: { maxSteps: 0, maxMinutes: 10, maxTokens: 1000, maxCostUsd: 1 },
        outputContract: { format: 'text', fields: [], schema: '' }, stopConditions: [], approval: 'none',
    }],
    completion: { requirePhases: ['work'], requireOutputs: [], criteria: ['The task is done'], verifyCommand: 'bun run test' },
    tools: { allow: ['shell'], deny: [] },
    maxSteps: 10,
    metadata: {},
};

const workflow = {
    id: 'workflow',
    name: 'Workflow',
    version: 1,
    description: '',
    trigger: { kind: 'manual', detail: null },
    inputs: [{ key: 'target', label: 'Target', type: 'string', required: true, default: null, options: [], description: '' }],
    steps: [
        { id: 'plan', kind: 'agent', dependsOn: [], prompt: 'Plan', budgets: { maxUsd: 1, maxTokens: 100, timeoutSeconds: 60 } },
        { id: 'build', kind: 'agent', dependsOn: ['plan'], prompt: 'Build', budgets: { maxUsd: 2, maxTokens: 200, timeoutSeconds: 120 } },
    ],
    artifacts: [],
    sla: { durationSeconds: 600, warnAtPercent: 80, escalateAfterSeconds: 0 },
    onFailure: { compensations: [], continueOnFailure: false },
    publishGate: { requiresApproval: false, checks: [] },
    metadata: {},
};

describe('studio specs against the real libraries', () => {
    it('parses, lints, compiles and simulates a harness', () => {
        const parsed = parseHarness(harness);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(normalizeIssues(lint(parsed.value)).filter((issue) => issue.level === 'error')).toEqual([]);
        const compiled = compile(parsed.value, { target: 'main' });
        expect(compiled.ok).toBe(true);
        expect(compiled.toolAllowlist).toEqual(['shell']);
        expect(compiled.systemPrompt).toContain('Work on main');
        const simulation = simulate(parsed.value, { kind: 'manual', risk: 'low' });
        expect(simulation.ok).toBe(true);
        expect(simulation.plan.map((phase) => phase.phaseId)).toEqual(['work']);
    });

    it('rejects an invalid harness instead of throwing', () => {
        expect(parseHarness({ name: 'No version' }).ok).toBe(false);
    });

    it('validates, estimates and simulates a workflow', () => {
        const parsed = parseWorkflow(workflow);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const validation = validateWf(parsed.value);
        expect(validation.valid).toBe(true);
        const estimate = planWf(parsed.value);
        expect(estimate.levels).toEqual([['plan'], ['build']]);
        expect(estimate.costUsd).toBe(3);
        expect(estimate.durationSeconds).toBe(180);
        const simulation = simulateWf(parsed.value, { target: 'main' });
        expect(simulation.failed).toEqual([]);
        expect(simulation.path).toEqual(['plan', 'build']);
    });

    it('routes deterministically and checks capabilities', () => {
        expect(route('job-1', 100)).toBe('b');
        expect(route('job-1', 0)).toBe('a');
        expect(route('job-1', 50)).toBe(route('job-1', 50));
        const check = capabilities(['shell', 'tool:write'], { name: 'runtime', version: '1.0.0', features: ['shell'], tools: [], providers: [] });
        expect(check.ok).toBe(false);
        expect(check.missing.map((entry) => entry.name)).toEqual(['write']);
    });
});
