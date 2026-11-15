import { describe, expect, it } from 'vitest';
import {
    WORKFLOW_TEMPLATE_IDS,
    WORKFLOW_TEMPLATES,
    checkGates,
    compareVersions,
    compareWorkflowVersions,
    compensationPlan,
    conditionReferences,
    estimateWorkflow,
    evaluateCondition,
    expandFanOut,
    instantiateTemplate,
    isWorkflowTemplateId,
    parallelBatches,
    parseCondition,
    planFanOut,
    resolveJoin,
    simulateWorkflow,
    slaStatus,
    topologicalLevels,
    topologicalOrder,
    validateArtifacts,
    validateWorkflow,
    validateWorkflowInputs,
    workflowSpecSchema,
} from '@agent-platform/api-contracts';
import type {
    FailurePolicy,
    Join,
    PublishGate,
    StepBudget,
    StepOutput,
    WorkflowInput,
    WorkflowSpec,
    WorkflowStep,
    WorkflowValueType,
} from '@agent-platform/api-contracts';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const budget = (timeoutSeconds = 0, maxUsd = 0, maxTokens = 0): StepBudget => ({ timeoutSeconds, maxUsd, maxTokens });

const step = (id: string, over: Partial<WorkflowStep> = {}): WorkflowStep => ({
    id,
    name: null,
    kind: 'agent',
    dependsOn: [],
    when: null,
    prompt: null,
    harness: null,
    tools: [],
    budgets: budget(),
    approvals: [],
    retry: { maxAttempts: 1, delaySeconds: 0, backoff: 'none', retryOn: [] },
    outputs: [],
    fanOut: null,
    join: null,
    ...over,
});

const input = (key: string, over: Partial<WorkflowInput> = {}): WorkflowInput => ({
    key,
    label: '',
    type: 'string',
    required: false,
    default: null,
    options: [],
    description: '',
    ...over,
});

const output = (key: string, type: WorkflowValueType = 'string', required = true): StepOutput => ({
    key,
    type,
    required,
    description: '',
});

const noFailure: FailurePolicy = { compensations: [], continueOnFailure: false };
const noGate: PublishGate = { requiresApproval: false, checks: [] };

const spec = (over: Partial<WorkflowSpec> = {}): WorkflowSpec => ({
    id: 'demo',
    name: 'Demo',
    version: 1,
    description: '',
    trigger: { kind: 'manual', detail: null },
    inputs: [],
    steps: [step('solo')],
    artifacts: [],
    sla: null,
    onFailure: noFailure,
    publishGate: noGate,
    metadata: {},
    ...over,
});

const codes = (issues: Array<{ code: string }>) => issues.map((item) => item.code);
const context = (inputs: Record<string, unknown> = {}, steps: Record<string, { outputs: Record<string, unknown> }> = {}) => ({
    inputs,
    steps,
});

/* ------------------------------------------------------------------ */
/* Schemas                                                             */
/* ------------------------------------------------------------------ */

describe('workflow schema', () => {
    it('applies defaults to the bare minimum definition', () => {
        const parsed = workflowSpecSchema.parse({
            id: 'demo-flow',
            name: 'Demo',
            version: 1,
            trigger: { kind: 'manual' },
            steps: [{ id: 'one', kind: 'agent' }],
        });
        expect(parsed.description).toBe('');
        expect(parsed.trigger.detail).toBeNull();
        expect(parsed.inputs).toEqual([]);
        expect(parsed.steps[0]!.budgets).toEqual({ maxUsd: 0, maxTokens: 0, timeoutSeconds: 0 });
        expect(parsed.steps[0]!.retry).toEqual({ maxAttempts: 1, delaySeconds: 0, backoff: 'none', retryOn: [] });
        expect(parsed.steps[0]!.dependsOn).toEqual([]);
        expect(parsed.steps[0]!.fanOut).toBeNull();
        expect(parsed.onFailure).toEqual({ compensations: [], continueOnFailure: false });
        expect(parsed.publishGate).toEqual({ requiresApproval: false, checks: [] });
        expect(parsed.artifacts).toEqual([]);
        expect(parsed.metadata).toEqual({});
    });

    it('rejects malformed ids and conditions', () => {
        const badId = workflowSpecSchema.safeParse({
            id: 'Not An Id',
            name: 'Demo',
            version: 1,
            trigger: { kind: 'manual' },
            steps: [{ id: 'one', kind: 'agent' }],
        });
        expect(badId.success).toBe(false);

        const badCondition = workflowSpecSchema.safeParse({
            id: 'demo',
            name: 'Demo',
            version: 1,
            trigger: { kind: 'manual' },
            steps: [{ id: 'one', kind: 'agent', when: 'inputs.x >' }],
        });
        expect(badCondition.success).toBe(false);

        const badStepId = workflowSpecSchema.safeParse({
            id: 'demo',
            name: 'Demo',
            version: 1,
            trigger: { kind: 'manual' },
            steps: [{ id: 'one-step', kind: 'agent' }],
        });
        expect(badStepId.success).toBe(false);
    });

    it('rejects unknown triggers and empty step lists', () => {
        expect(
            workflowSpecSchema.safeParse({
                id: 'demo',
                name: 'Demo',
                version: 1,
                trigger: { kind: 'deploy' },
                steps: [{ id: 'one', kind: 'agent' }],
            }).success,
        ).toBe(false);
        expect(
            workflowSpecSchema.safeParse({
                id: 'demo',
                name: 'Demo',
                version: 1,
                trigger: { kind: 'manual' },
                steps: [],
            }).success,
        ).toBe(false);
    });
});

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

describe('validateWorkflow', () => {
    it('accepts a clean diamond', () => {
        const result = validateWorkflow(
            spec({
                steps: [
                    step('a'),
                    step('b', { dependsOn: ['a'] }),
                    step('c', { dependsOn: ['a'] }),
                    step('d', { dependsOn: ['b', 'c'] }),
                ],
            }),
        );
        expect(result.valid).toBe(true);
        expect(result.errors).toEqual([]);
    });

    it('finds duplicate ids, unknown and self dependencies', () => {
        const result = validateWorkflow(
            spec({
                steps: [
                    step('a'),
                    step('a'),
                    step('b', { dependsOn: ['ghost'] }),
                    step('c', { dependsOn: ['c'] }),
                ],
            }),
        );
        expect(codes(result.errors)).toContain('duplicate-step-id');
        expect(codes(result.errors)).toContain('unknown-dependency');
        expect(codes(result.errors)).toContain('self-dependency');
        expect(result.valid).toBe(false);
    });

    it('finds cycles once', () => {
        const result = validateWorkflow(
            spec({
                steps: [
                    step('a', { dependsOn: ['b'] }),
                    step('b', { dependsOn: ['a'] }),
                    step('c'),
                ],
            }),
        );
        expect(codes(result.errors).filter((code) => code === 'cycle')).toHaveLength(1);
    });

    it('reports steps that no root can reach', () => {
        const result = validateWorkflow(
            spec({
                steps: [
                    step('root'),
                    step('lost', { dependsOn: ['ghost'] }),
                    step('after', { dependsOn: ['lost'] }),
                ],
            }),
        );
        expect(codes(result.errors)).toContain('unknown-dependency');
        expect(codes(result.errors).filter((code) => code === 'unreachable')).toHaveLength(2);
    });

    it('warns about a root with no dependents but keeps the workflow valid', () => {
        const result = validateWorkflow(
            spec({
                steps: [step('a'), step('b', { dependsOn: ['a'] }), step('side')],
            }),
        );
        expect(result.valid).toBe(true);
        expect(codes(result.warnings)).toContain('orphan-step');
    });

    it('checks join rules, including the fan-out exception', () => {
        const bad = validateWorkflow(
            spec({
                inputs: [input('items', { type: 'array' })],
                steps: [
                    step('one'),
                    step('merge', { kind: 'join', dependsOn: ['one'], join: { policy: 'all', quorum: 1, onSkipped: 'wait' } }),
                    step('two', { join: { policy: 'all', quorum: 1, onSkipped: 'wait' } }),
                ],
            }),
        );
        expect(codes(bad.errors)).toContain('join-needs-dependencies');
        expect(codes(bad.errors)).toContain('invalid-join');

        const missingPolicy = validateWorkflow(
            spec({
                steps: [step('one'), step('two'), step('merge', { kind: 'join', dependsOn: ['one', 'two'] })],
            }),
        );
        expect(codes(missingPolicy.errors)).toContain('join-without-policy');

        const fanOutJoin = validateWorkflow(
            spec({
                inputs: [input('items', { type: 'array' })],
                steps: [
                    step('producer', { fanOut: { over: 'inputs.items', itemName: 'item', maxInstances: 5 } }),
                    step('merge', {
                        kind: 'join',
                        dependsOn: ['producer'],
                        join: { policy: 'all', quorum: 1, onSkipped: 'wait' },
                    }),
                ],
            }),
        );
        expect(fanOutJoin.valid).toBe(true);

        const quorum = validateWorkflow(
            spec({
                steps: [
                    step('one'),
                    step('two'),
                    step('merge', { kind: 'join', dependsOn: ['one', 'two'], join: { policy: 'quorum', quorum: 5, onSkipped: 'wait' } }),
                ],
            }),
        );
        expect(codes(quorum.errors)).toContain('join-quorum');
    });

    it('checks fan-out sources and placement', () => {
        const result = validateWorkflow(
            spec({
                inputs: [input('items', { type: 'array' })],
                steps: [
                    step('a'),
                    step('approve', {
                        kind: 'approval',
                        dependsOn: ['a'],
                        approvals: [{ role: 'lead', quorum: 1 }],
                        fanOut: { over: 'inputs.items', itemName: 'item', maxInstances: 5 },
                    }),
                    step('bad', { fanOut: { over: 'inputs.items.deep', itemName: 'item', maxInstances: 5 } }),
                    step('missing', { fanOut: { over: 'inputs.nope', itemName: 'item', maxInstances: 5 } }),
                ],
            }),
        );
        expect(codes(result.errors)).toContain('approval-fanout');
        expect(codes(result.errors)).toContain('invalid-fanout');
        expect(codes(result.errors)).toContain('invalid-fanout-source');
        expect(codes(result.errors)).toContain('unknown-input');
    });

    it('checks condition references, direction and placement', () => {
        const result = validateWorkflow(
            spec({
                inputs: [input('risk', { type: 'enum', options: ['low', 'high'] })],
                steps: [
                    step('first', { outputs: [output('value', 'number')] }),
                    step('second', { dependsOn: ['first'], when: 'steps.first.outputs.value > 0' }),
                    step('forward', { when: 'steps.later.outputs.value > 0' }),
                    step('later', { dependsOn: ['first'], outputs: [output('value', 'number')] }),
                    step('typo', { dependsOn: ['first'], when: 'inputs.riisk == "high"' }),
                    step('wrongOutput', { dependsOn: ['first'], when: 'steps.first.outputs.nope == 1' }),
                    step('bare', { dependsOn: ['first'], when: 'risk == "high"' }),
                ],
            }),
        );
        expect(result.valid).toBe(false);
        expect(codes(result.errors)).toContain('forward-reference');
        expect(codes(result.errors)).toContain('unknown-input');
        expect(codes(result.errors)).toContain('unknown-output-reference');
        expect(codes(result.errors)).toContain('invalid-condition-reference');
    });

    it('checks approval placement', () => {
        const result = validateWorkflow(
            spec({
                steps: [
                    step('work'),
                    step('rootApproval', { kind: 'approval' }),
                    step('noApprovers', { kind: 'approval', dependsOn: ['work'] }),
                    step('impostor', { dependsOn: ['work'], approvals: [{ role: 'lead', quorum: 1 }] }),
                ],
            }),
        );
        expect(codes(result.errors)).toContain('approval-without-approvers');
        expect(codes(result.errors)).toContain('approval-without-context');
        expect(codes(result.errors)).toContain('approvals-on-non-approval');
    });

    it('checks inputs and enum defaults', () => {
        const result = validateWorkflow(
            spec({
                inputs: [
                    input('risk', { type: 'enum', options: [] }),
                    input('risk'),
                    input('mode', { type: 'enum', options: ['a', 'b'], default: 'c' }),
                ],
            }),
        );
        expect(codes(result.errors)).toContain('duplicate-input');
        expect(codes(result.errors)).toContain('enum-without-options');
        expect(codes(result.errors)).toContain('invalid-input-default');
    });

    it('checks artifact sources and types', () => {
        const result = validateWorkflow(
            spec({
                steps: [
                    step('one', { outputs: [output('text', 'string'), output('count', 'number')] }),
                    step('two', { dependsOn: ['one'] }),
                ],
                artifacts: [
                    { key: 'good', type: 'string', from: { step: 'one', output: 'text' }, required: true },
                    { key: 'mismatch', type: 'number', from: { step: 'one', output: 'text' }, required: true },
                    { key: 'ghost', type: 'string', from: { step: 'two', output: 'nope' }, required: true },
                    { key: 'ghostStep', type: 'string', from: { step: 'nope', output: 'x' }, required: true },
                ],
            }),
        );
        expect(codes(result.errors)).toContain('unknown-artifact-source');
        expect(codes(result.warnings)).toContain('artifact-type-mismatch');
    });

    it('checks publish gates', () => {
        const result = validateWorkflow(
            spec({
                steps: [step('work'), step('agentCheck')],
                publishGate: { requiresApproval: true, checks: ['agentCheck', 'ghost'] },
            }),
        );
        expect(codes(result.errors)).toContain('publish-check-not-check');
        expect(codes(result.errors)).toContain('unknown-publish-check');
        expect(codes(result.errors)).toContain('publish-approval-missing');
    });

    it('checks failure compensation wiring', () => {
        const result = validateWorkflow(
            spec({
                steps: [
                    step('work'),
                    step('rollback', { kind: 'compensation', dependsOn: ['work'] }),
                    step('wrong', { kind: 'compensation' }),
                    step('after', { dependsOn: ['rollback'] }),
                ],
                onFailure: {
                    compensations: [
                        { on: ['timeout'], steps: ['rollback'] },
                        { on: ['step-failed'], steps: ['wrong', 'work'] },
                        { on: ['check-failed'], steps: ['ghost'] },
                    ],
                    continueOnFailure: false,
                },
            }),
        );
        expect(codes(result.errors)).toContain('invalid-compensation-step');
        expect(codes(result.errors)).toContain('unknown-compensation-step');
        expect(codes(result.errors)).toContain('compensation-in-path');
    });
});

/* ------------------------------------------------------------------ */
/* Graph order and estimates                                           */
/* ------------------------------------------------------------------ */

describe('topological planning', () => {
    const diamond = spec({
        steps: [
            step('a', { budgets: budget(60, 0.1, 100) }),
            step('b', { dependsOn: ['a'], budgets: budget(100, 0.2, 200) }),
            step('c', { dependsOn: ['a'], budgets: budget(30, 0.3, 300) }),
            step('d', { dependsOn: ['b', 'c'], budgets: budget(20, 0.4, 400) }),
        ],
    });

    it('orders steps and levels stably', () => {
        expect(topologicalOrder(diamond)).toEqual(['a', 'b', 'c', 'd']);
        expect(topologicalLevels(diamond)).toEqual([['a'], ['b', 'c'], ['d']]);
        expect(parallelBatches(diamond)).toEqual([
            { level: 0, steps: ['a'] },
            { level: 1, steps: ['b', 'c'] },
            { level: 2, steps: ['d'] },
        ]);
    });

    it('estimates the critical path and totals', () => {
        const estimate = estimateWorkflow(diamond);
        expect(estimate.criticalPath).toEqual(['a', 'b', 'd']);
        expect(estimate.durationSeconds).toBe(180);
        expect(estimate.costUsd).toBeCloseTo(1);
        expect(estimate.tokens).toBe(1000);
        expect(estimate.parallelWidth).toBe(2);
        expect(estimate.batches.map((batch) => batch.steps)).toEqual([['a'], ['b', 'c'], ['d']]);
    });

    it('breaks duration ties by spec order', () => {
        const tied = spec({
            steps: [
                step('a', { budgets: budget(10) }),
                step('b', { dependsOn: ['a'], budgets: budget(10) }),
                step('c', { dependsOn: ['a'], budgets: budget(10) }),
            ],
        });
        expect(estimateWorkflow(tied).criticalPath).toEqual(['a', 'b']);
    });

    it('throws on cycles, unknown dependencies and duplicate ids', () => {
        expect(() => topologicalOrder(spec({ steps: [step('a', { dependsOn: ['b'] }), step('b', { dependsOn: ['a'] })] }))).toThrow(
            /cycle/i,
        );
        expect(() => topologicalOrder(spec({ steps: [step('a', { dependsOn: ['ghost'] })] }))).toThrow(/unknown/i);
        expect(() => topologicalOrder(spec({ steps: [step('a'), step('a')] }))).toThrow(/duplicate/i);
    });
});

/* ------------------------------------------------------------------ */
/* Conditions                                                          */
/* ------------------------------------------------------------------ */

describe('conditions', () => {
    const ctx = context(
        { risk: 'high', count: 3, enabled: true, env: 'staging', empty: null },
        { scan: { outputs: { critical: 2, files: ['a.ts', 'b.ts'] } } },
    );

    it('evaluates equality, comparisons and booleans', () => {
        expect(evaluateCondition("inputs.risk == 'high'", ctx)).toBe(true);
        expect(evaluateCondition('inputs.risk != "low"', ctx)).toBe(true);
        expect(evaluateCondition('inputs.count > 2', ctx)).toBe(true);
        expect(evaluateCondition('inputs.count >= 3 and inputs.count <= 3', ctx)).toBe(true);
        expect(evaluateCondition('inputs.enabled', ctx)).toBe(true);
        expect(evaluateCondition('not inputs.enabled', ctx)).toBe(false);
        expect(evaluateCondition('!inputs.enabled', ctx)).toBe(false);
        expect(evaluateCondition('inputs.enabled && inputs.risk == "high"', ctx)).toBe(true);
        expect(evaluateCondition("inputs.risk == 'low' or inputs.count == 3", ctx)).toBe(true);
        expect(evaluateCondition("(inputs.risk == 'low' or inputs.env == 'staging') and inputs.count > 10", ctx)).toBe(false);
    });

    it('evaluates step outputs and membership', () => {
        expect(evaluateCondition('steps.scan.outputs.critical > 1', ctx)).toBe(true);
        expect(evaluateCondition("'a.ts' in steps.scan.outputs.files", ctx)).toBe(true);
        expect(evaluateCondition("inputs.env in ['staging', 'production']", ctx)).toBe(true);
        expect(evaluateCondition("inputs.env in ['qa']", ctx)).toBe(false);
        expect(evaluateCondition('inputs.missing == null', ctx)).toBe(true);
        expect(evaluateCondition('inputs.missing != null', ctx)).toBe(false);
        expect(evaluateCondition('inputs.empty == null', ctx)).toBe(true);
    });

    it('treats unknown references as absent instead of throwing', () => {
        expect(evaluateCondition('inputs.unknown == 1', ctx)).toBe(false);
        expect(evaluateCondition('inputs.unknown != 1', ctx)).toBe(true);
        expect(evaluateCondition('steps.unknown.outputs.x > 1', ctx)).toBe(false);
        expect(evaluateCondition('inputs.count > 1', context())).toBe(false);
    });

    it('throws on syntax errors', () => {
        expect(() => parseCondition('inputs.x >')).toThrow();
        expect(() => parseCondition('inputs.x == ')).toThrow();
        expect(() => parseCondition('(inputs.x == 1')).toThrow();
        expect(() => parseCondition("inputs.x == 'unterminated")).toThrow();
        expect(() => parseCondition('inputs.x @ 1')).toThrow();
    });

    it('collects references for validation', () => {
        expect(conditionReferences("inputs.risk == 'high' and steps.scan.outputs.critical > 0")).toEqual({
            inputs: ['risk'],
            outputs: [{ step: 'scan', output: 'critical' }],
            invalid: [],
        });
        expect(conditionReferences('risk == audit.value')).toEqual({ inputs: [], outputs: [], invalid: ['risk', 'audit.value'] });
    });
});

/* ------------------------------------------------------------------ */
/* Fan-out / fan-in                                                    */
/* ------------------------------------------------------------------ */

describe('fan-out and joins', () => {
    it('expands a field into instances', () => {
        const fanOut = { over: 'inputs.packages', itemName: 'package', maxInstances: 5 };
        expect(expandFanOut(fanOut, ['a', 'b'])).toEqual([
            { index: 0, key: 'package[0]', value: 'a' },
            { index: 1, key: 'package[1]', value: 'b' },
        ]);
        expect(expandFanOut({ ...fanOut, maxInstances: 2 }, [1, 2])).toHaveLength(2);
        expect(() => expandFanOut({ ...fanOut, maxInstances: 2 }, [1, 2, 3])).toThrow(/above the limit/);
        expect(() => expandFanOut(fanOut, 'nope')).toThrow(/expected an array/);
    });

    it('resolves the fan-out field from inputs or upstream outputs', () => {
        const fanOutStep = step('pack', { fanOut: { over: 'inputs.packages', itemName: 'package', maxInstances: 5 } });
        expect(planFanOut(fanOutStep, context({ packages: ['a'] })).map((item) => item.value)).toEqual(['a']);
        expect(planFanOut(step('plain'), context())).toEqual([]);

        const fromOutput = step('pack', { fanOut: { over: 'steps.plan.outputs.items', itemName: 'item', maxInstances: 5 } });
        expect(planFanOut(fromOutput, context({}, { plan: { outputs: { items: [1, 2] } } }))).toHaveLength(2);
    });

    it('applies all, any and quorum join policies', () => {
        const all: Join = { policy: 'all', quorum: 1, onSkipped: 'wait' };
        expect(resolveJoin(all, 3, 3)).toEqual({ satisfied: true, quorum: 3, completed: 3, total: 3, waiting: 0, failed: 0 });
        expect(resolveJoin(all, 2, 3, 1)).toMatchObject({ satisfied: false, waiting: 0, failed: 1 });

        const any: Join = { policy: 'any', quorum: 1, onSkipped: 'continue' };
        expect(resolveJoin(any, 1, 3, 1)).toMatchObject({ satisfied: true, quorum: 1, waiting: 1 });
        expect(resolveJoin(any, 0, 3)).toMatchObject({ satisfied: false });

        const quorum: Join = { policy: 'quorum', quorum: 2, onSkipped: 'wait' };
        expect(resolveJoin(quorum, 2, 3)).toMatchObject({ satisfied: true, quorum: 2, waiting: 1 });
        expect(resolveJoin(quorum, 1, 3)).toMatchObject({ satisfied: false });
        expect(resolveJoin(quorum, 0, 0)).toMatchObject({ satisfied: false, quorum: 0 });
    });
});

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

describe('templates', () => {
    it('ships six valid, typed templates', () => {
        expect(WORKFLOW_TEMPLATE_IDS).toEqual(['review', 'investigate', 'test', 'migrate', 'release', 'security-audit']);
        for (const id of WORKFLOW_TEMPLATE_IDS) {
            const template = WORKFLOW_TEMPLATES[id];
            const validation = validateWorkflow(template);
            expect(validation.errors, id).toEqual([]);
            expect(validation.valid, id).toBe(true);
            expect(template.metadata.template, id).toBe(id);
            expect(isWorkflowTemplateId(id)).toBe(true);
        }
        expect(isWorkflowTemplateId('nope')).toBe(false);
    });

    it('instantiates with defaults and reports missing required inputs', () => {
        const instance = instantiateTemplate('review', { repository: 'o/r', pullRequest: 12 });
        expect(instance.missing).toEqual([]);
        expect(instance.values).toEqual({ repository: 'o/r', pullRequest: 12, risk: 'low' });
        expect(instance.issues).toEqual([]);

        const incomplete = instantiateTemplate('review', { repository: 'o/r' });
        expect(incomplete.missing).toEqual(['pullRequest']);
        expect(incomplete.values).toEqual({ repository: 'o/r', risk: 'low' });
    });

    it('flags invalid and unknown values', () => {
        const bad = instantiateTemplate('test', { repository: 7, environment: 'qa', extra: true });
        expect(bad.issues.map((item) => item.code)).toEqual(
            expect.arrayContaining(['invalid-input', 'unknown-input', 'invalid-input']),
        );
        expect(bad.missing).toEqual([]);
    });

    it('returns a fresh copy each time', () => {
        const first = instantiateTemplate('release', { repository: 'o/r', version: '1.0.0' });
        first.spec.steps[0]!.id = 'mutated';
        expect(WORKFLOW_TEMPLATES.release.steps[0]!.id).toBe('build');
        expect(instantiateTemplate('release', {}).spec.steps[0]!.id).toBe('build');
    });

    it('gives the migrate template a fan-out followed by a join', () => {
        const migrate = WORKFLOW_TEMPLATES.migrate;
        const consumers = migrate.steps.find((item) => item.id === 'migrate');
        const join = migrate.steps.find((item) => item.kind === 'join');
        expect(consumers?.fanOut?.over).toBe('inputs.packages');
        expect(join?.dependsOn).toEqual(['migrate']);
        expect(validateWorkflow(migrate).valid).toBe(true);
    });
});

/* ------------------------------------------------------------------ */
/* Gates                                                               */
/* ------------------------------------------------------------------ */

describe('gates', () => {
    const gated = spec({
        inputs: [input('repository', { required: true })],
        steps: [
            step('work', { outputs: [output('text')] }),
            step('verify', { kind: 'check', dependsOn: ['work'] }),
            step('signoff', { kind: 'approval', dependsOn: ['work'], approvals: [{ role: 'lead', quorum: 1 }] }),
        ],
        artifacts: [{ key: 'text', type: 'string', from: { step: 'work', output: 'text' }, required: true }],
        publishGate: { requiresApproval: true, checks: ['verify'] },
        sla: { durationSeconds: 60, warnAtPercent: 80, escalateAfterSeconds: 0 },
    });

    it('lists every blocker', () => {
        const result = checkGates(gated, { artifacts: {} });
        expect(result.passed).toBe(false);
        expect(codes(result.blockers)).toEqual(
            expect.arrayContaining(['approval-required', 'check-missing', 'publish-approval', 'missing-artifact']),
        );
        expect(result.blockers.find((blocker) => blocker.code === 'missing-artifact')?.kind).toBe('artifact');
    });

    it('passes with approvals, checks and artifacts', () => {
        const result = checkGates(gated, {
            approved: ['signoff'],
            checks: { verify: true },
            artifacts: { work: { text: 'done' } },
        });
        expect(result).toEqual({ passed: true, blockers: [] });
    });

    it('reports failed checks and overdue SLAs', () => {
        const result = checkGates(gated, {
            approved: ['signoff'],
            checks: { verify: false },
            artifacts: { work: { text: 'done' } },
            startedAt: 0,
            now: 90_000,
        });
        expect(codes(result.blockers)).toEqual(expect.arrayContaining(['check-failed', 'sla-overdue']));
        expect(result.blockers.find((blocker) => blocker.code === 'sla-overdue')?.kind).toBe('sla');
    });

    it('escalates an SLA past the escalation delay', () => {
        const escalating = spec({ sla: { durationSeconds: 60, warnAtPercent: 50, escalateAfterSeconds: 30 } });
        const result = checkGates(escalating, { startedAt: 0, now: 100_000 });
        expect(codes(result.blockers)).toContain('sla-escalated');
    });
});

/* ------------------------------------------------------------------ */
/* Simulator                                                           */
/* ------------------------------------------------------------------ */

describe('simulator', () => {
    it('selects the low-risk review path and skips sign-off', () => {
        const run = simulateWorkflow(
            WORKFLOW_TEMPLATES.review,
            { repository: 'o/r', pullRequest: 1, risk: 'low' },
            { checks: { lint: true } },
        );
        expect(run.statuses).toEqual({
            gather: 'run',
            review: 'run',
            lint: 'run',
            signoff: 'skipped',
            publish: 'run',
        });
        expect(run.path).toEqual(['gather', 'review', 'lint', 'publish']);
        expect(run.skipped).toEqual(['signoff']);
        expect(run.approvals).toEqual([]);
        expect(run.failed).toEqual([]);
        expect(run.costUsd).toBeCloseTo(1.15);
        expect(run.durationSeconds).toBe(960);
        expect(run.criticalPath).toEqual(['gather', 'review', 'lint', 'publish']);
    });

    it('waits for sign-off on a high-risk review', () => {
        const run = simulateWorkflow(WORKFLOW_TEMPLATES.review, { repository: 'o/r', pullRequest: 1, risk: 'high' });
        expect(run.statuses.signoff).toBe('awaiting-approval');
        expect(run.approvals).toEqual(['signoff']);
        expect(run.path).toContain('signoff');

        const approved = simulateWorkflow(
            WORKFLOW_TEMPLATES.review,
            { repository: 'o/r', pullRequest: 1, risk: 'high' },
            { approved: ['signoff'] },
        );
        expect(approved.statuses.signoff).toBe('run');
        expect(approved.approvals).toEqual([]);
    });

    it('evaluates step-output conditions and skips dependents', () => {
        const base = { repository: 'o/r' };
        const failing = simulateWorkflow(WORKFLOW_TEMPLATES.test, base, {
            outputs: { test: { passed: 3, failed: 2 } },
        });
        expect(failing.statuses.triage).toBe('run');

        const green = simulateWorkflow(WORKFLOW_TEMPLATES.test, base, {
            outputs: { test: { passed: 5, failed: 0 } },
        });
        expect(green.statuses.triage).toBe('skipped');
        expect(green.skipped).toContain('triage');
    });

    it('skips everything downstream of a failure', () => {
        const run = simulateWorkflow(WORKFLOW_TEMPLATES.test, { repository: 'o/r' }, { fail: ['test'] });
        expect(run.failed).toEqual(['test']);
        expect(run.statuses.triage).toBe('skipped');
        expect(run.statuses.flake).toBe('skipped');
        expect(run.statuses.report).toBe('skipped');
        expect(run.path).toEqual(['checkout', 'test']);
    });

    it('fails a check whose result is false', () => {
        const run = simulateWorkflow(WORKFLOW_TEMPLATES.test, { repository: 'o/r' }, { checks: { flake: false } });
        expect(run.statuses.flake).toBe('failed');
        expect(run.path).toContain('flake');
    });

    it('never touches the outside world', () => {
        const before = JSON.stringify(WORKFLOW_TEMPLATES.release);
        simulateWorkflow(WORKFLOW_TEMPLATES.release, { repository: 'o/r', version: '1.0.0' });
        expect(JSON.stringify(WORKFLOW_TEMPLATES.release)).toBe(before);
    });
});

/* ------------------------------------------------------------------ */
/* Inputs and artifacts                                                */
/* ------------------------------------------------------------------ */

describe('inputs', () => {
    const defined = spec({
        inputs: [
            input('repository', { required: true }),
            input('count', { type: 'number' }),
            input('dryRun', { type: 'boolean' }),
            input('environment', { type: 'enum', options: ['staging', 'production'] }),
            input('packages', { type: 'array' }),
            input('config', { type: 'object' }),
        ],
    });

    it('accepts well-typed values', () => {
        const result = validateWorkflowInputs(defined, {
            repository: 'o/r',
            count: 2,
            dryRun: true,
            environment: 'staging',
            packages: ['a'],
            config: { a: 1 },
        });
        expect(result).toEqual({ valid: true, issues: [] });
    });

    it('reports missing and mistyped values', () => {
        const result = validateWorkflowInputs(defined, {
            count: 'two',
            dryRun: 1,
            environment: 'qa',
            packages: 'a',
            config: [],
        });
        expect(result.valid).toBe(false);
        expect(codes(result.issues)).toEqual(expect.arrayContaining(['missing-input', 'invalid-input']));
        expect(result.issues.filter((item) => item.code === 'invalid-input')).toHaveLength(5);
    });

    it('warns about extra values without invalidating', () => {
        const result = validateWorkflowInputs(defined, { repository: 'o/r', extra: 1 });
        expect(result.valid).toBe(true);
        expect(codes(result.issues)).toContain('unknown-input');
    });
});

describe('artifacts', () => {
    const artifactSpec = spec({
        steps: [
            step('work', {
                outputs: [output('text'), output('count', 'number', false), output('note', 'string', false), output('data', 'object')],
            }),
        ],
        artifacts: [
            { key: 'text', type: 'string', from: { step: 'work', output: 'text' }, required: true },
            { key: 'count', type: 'number', from: { step: 'work', output: 'count' }, required: false },
        ],
    });

    it('accepts complete, correctly typed outputs', () => {
        const result = validateArtifacts(artifactSpec, {
            work: { text: 'ok', count: 3, data: { a: 1 } },
        });
        expect(result).toEqual({ valid: true, errors: [] });
    });

    it('reports missing and mistyped outputs', () => {
        const result = validateArtifacts(artifactSpec, { work: { count: 'three', data: [] } });
        expect(result.valid).toBe(false);
        expect(codes(result.errors)).toEqual(
            expect.arrayContaining(['missing-output', 'invalid-output-type', 'missing-artifact', 'artifact-type-mismatch']),
        );
    });

    it('allows optional outputs and artifacts to be absent', () => {
        const result = validateArtifacts(artifactSpec, { work: { text: 'ok', data: {} } });
        expect(result.errors).toEqual([]);
    });
});

/* ------------------------------------------------------------------ */
/* Failure compensation                                                */
/* ------------------------------------------------------------------ */

describe('compensation', () => {
    const compensating = spec({
        steps: [
            step('work'),
            step('rollback', { kind: 'compensation', dependsOn: ['work'] }),
            step('notice', { kind: 'compensation' }),
        ],
        onFailure: {
            compensations: [
                { on: ['timeout'], steps: ['rollback'] },
                { on: ['step-failed', 'timeout'], steps: ['notice'] },
            ],
            continueOnFailure: false,
        },
    });

    it('maps a failure kind to its steps in workflow order', () => {
        expect(compensationPlan(compensating, 'timeout')).toEqual({
            failure: 'timeout',
            steps: ['rollback', 'notice'],
            matched: true,
        });
        expect(compensationPlan(compensating, 'step-failed').steps).toEqual(['notice']);
        expect(compensationPlan(compensating, 'publish-rejected')).toEqual({
            failure: 'publish-rejected',
            steps: [],
            matched: false,
        });
    });

    it('validates a compensation-only workflow', () => {
        expect(validateWorkflow(compensating).valid).toBe(true);
    });
});

/* ------------------------------------------------------------------ */
/* SLA                                                                 */
/* ------------------------------------------------------------------ */

describe('SLA', () => {
    const withSla = spec({ sla: { durationSeconds: 100, warnAtPercent: 80, escalateAfterSeconds: 10 } });

    it('computes the deadline, remaining time and states', () => {
        expect(slaStatus(withSla, 0, 50_000)).toMatchObject({
            deadline: '1970-01-01T00:01:40.000Z',
            remainingSeconds: 50,
            usedPercent: 50,
            state: 'ok',
            overdue: false,
        });
        expect(slaStatus(withSla, 0, 85_000)).toMatchObject({ state: 'warning', usedPercent: 85, overdue: false });
        expect(slaStatus(withSla, 0, 100_000)).toMatchObject({ state: 'overdue', remainingSeconds: 0, overdue: true });
        expect(slaStatus(withSla, 0, 110_000)).toMatchObject({ state: 'escalated', remainingSeconds: -10, overdue: true });
    });

    it('returns null without an SLA and rejects bad dates', () => {
        expect(slaStatus(spec(), 0)).toBeNull();
        expect(() => slaStatus(withSla, 'not-a-date', 0)).toThrow(/Cannot read date/);
    });
});

/* ------------------------------------------------------------------ */
/* Migration                                                           */
/* ------------------------------------------------------------------ */

describe('migration', () => {
    const v1 = spec({
        version: 1,
        inputs: [input('repository', { required: true }), input('risk')],
        steps: [
            step('build', { name: 'Build', outputs: [output('image'), output('digest', 'string', false)] }),
            step('publish', { dependsOn: ['build'] }),
        ],
        publishGate: { requiresApproval: false, checks: [] },
    });

    it('compares version numbers', () => {
        expect(compareVersions(1, 2)).toBe(-1);
        expect(compareVersions(2, 2)).toBe(0);
        expect(compareVersions(3, 2)).toBe(1);
    });

    it('accepts a backward-compatible version', () => {
        const v2 = spec({
            version: 2,
            inputs: [input('repository', { required: true }), input('risk'), input('mode', { default: 'fast' })],
            steps: v1.steps,
        });
        const report = compareWorkflowVersions(v1, v2);
        expect(report.compatible).toBe(true);
        expect(report.breaking).toEqual([]);
        expect(report.addedInputs).toEqual(['mode']);
        expect(report.fromVersion).toBe(1);
        expect(report.toVersion).toBe(2);
    });

    it('flags new required inputs and type changes', () => {
        const v2 = spec({
            version: 2,
            inputs: [input('repository', { required: true }), input('risk', { type: 'number' }), input('target', { required: true })],
            steps: v1.steps,
        });
        const report = compareWorkflowVersions(v1, v2);
        expect(report.compatible).toBe(false);
        expect(codes(report.breaking)).toEqual(expect.arrayContaining(['required-input-added', 'input-type-changed']));
    });

    it('flags removed outputs and removed steps', () => {
        const dropped = spec({
            version: 2,
            inputs: v1.inputs,
            steps: [step('build', { name: 'Build', outputs: [] })],
        });
        const report = compareWorkflowVersions(v1, dropped);
        expect(report.compatible).toBe(false);
        expect(report.removedOutputs).toEqual(['build.image', 'build.digest']);
        expect(report.removedSteps).toEqual(['publish']);
        expect(codes(report.breaking)).toContain('removed-output');
        expect(codes(report.warnings)).toContain('step-removed');
    });

    it('detects renamed steps instead of removing them', () => {
        const renamed = spec({
            version: 2,
            inputs: v1.inputs,
            steps: [
                step('compile', { name: 'Build', outputs: [output('image'), output('digest', 'string', false)] }),
                step('publish', { dependsOn: ['compile'] }),
            ],
        });
        const report = compareWorkflowVersions(v1, renamed);
        expect(report.renamedSteps).toEqual([{ from: 'build', to: 'compile' }]);
        expect(report.removedSteps).toEqual([]);
        expect(report.addedSteps).toEqual([]);
        expect(codes(report.warnings)).toContain('step-renamed');
        expect(report.compatible).toBe(true);
    });

    it('flags new approvals, changed quorum and publishing approval', () => {
        const approved = spec({
            version: 2,
            inputs: v1.inputs,
            steps: [
                ...v1.steps,
                step('signoff', { kind: 'approval', dependsOn: ['build'], approvals: [{ role: 'lead', quorum: 1 }] }),
            ],
            publishGate: { requiresApproval: true, checks: [] },
        });
        const report = compareWorkflowVersions(v1, approved);
        expect(report.compatible).toBe(false);
        expect(report.approvalsAdded).toEqual(['signoff', 'publishGate']);
        expect(codes(report.breaking).filter((code) => code === 'required-approval-added')).toHaveLength(2);

        const stricter = spec({
            version: 2,
            inputs: v1.inputs,
            steps: [
                ...v1.steps,
                step('signoff', { kind: 'approval', dependsOn: ['build'], approvals: [{ role: 'lead', quorum: 3 }] }),
            ],
            publishGate: { requiresApproval: true, checks: [] },
        });
        expect(codes(compareWorkflowVersions(approved, stricter).breaking)).toContain('approval-changed');
    });

    it('warns when the version did not increase or the trigger changed', () => {
        const same = spec({ version: 1, inputs: v1.inputs, steps: v1.steps, trigger: { kind: 'pr', detail: null } });
        const report = compareWorkflowVersions(v1, same);
        expect(codes(report.warnings)).toEqual(expect.arrayContaining(['version-not-increased', 'trigger-changed']));
        expect(report.compatible).toBe(true);
    });
});
