import { describe, expect, it } from 'vitest';
import { workflowSpecSchema } from '@agent-platform/api-contracts';
import type { WorkflowSpec } from '@agent-platform/api-contracts';
import {
    applyAction,
    applyInstanceResult,
    applySla,
    createRunState,
    decideApproval,
    gateBlockersFor,
    joinProgress,
    planNextAction,
    resolveInputs,
    retryAllowed,
    retryDelayMs,
    retryFailedRun,
    retryStep,
    settleRun,
    skipStep,
    subWorkflowRef,
    type WorkflowAction,
} from './workflow-runner.plan';

const t0 = new Date('2026-01-01T00:00:00.000Z');
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1_000);

const specOf = (steps: Array<Record<string, unknown>>, over: Record<string, unknown> = {}): WorkflowSpec =>
    workflowSpecSchema.parse({
        id: 'demo',
        name: 'Demo',
        version: 1,
        trigger: { kind: 'manual' },
        steps,
        ...over,
    });

const runOf = (spec: WorkflowSpec, inputs: Record<string, unknown> = {}) =>
    createRunState({
        id: 'run-1',
        runScope: 'global',
        workflow: { key: 'demo', scope: 'global', version: 1, specId: spec.id, specVersion: spec.version, name: spec.name },
        spec,
        trigger: spec.trigger,
        source: null,
        inputs,
        actor: null,
        parent: null,
        now: t0,
    });

const start = (run: ReturnType<typeof runOf>, spec: WorkflowSpec, now = t0): Extract<WorkflowAction, { kind: 'start' }> => {
    const action = planNextAction(spec, run, now);
    expect(action.kind).toBe('start');
    applyAction(run, spec, action, now);
    return action as Extract<WorkflowAction, { kind: 'start' }>;
};

const succeed = (run: ReturnType<typeof runOf>, spec: WorkflowSpec, stepId: string, outputs: Record<string, unknown> = {}, now = t0) => {
    applyInstanceResult(run, spec, stepId, stepId, { status: 'succeeded', outputs }, now);
};

describe('workflow plan: inputs and creation', () => {
    it('applies defaults, keeps extras and validates required inputs', () => {
        const spec = specOf([{ id: 'only', kind: 'agent' }], {
            inputs: [
                { key: 'environment', type: 'enum', default: 'staging', options: ['staging', 'production'] },
                { key: 'repository', type: 'string', required: true },
            ],
        });
        const resolved = resolveInputs(spec, { repository: 'acme/app', extra: 1 });
        expect(resolved).toEqual({ environment: 'staging', repository: 'acme/app', extra: 1 });
    });

    it('pins the workflow document version and initializes every step as pending', () => {
        const spec = specOf([{ id: 'a', kind: 'agent' }, { id: 'b', kind: 'check', dependsOn: ['a'] }]);
        const run = runOf(spec);
        expect(run.workflow.version).toBe(1);
        expect(run.steps.a).toMatchObject({ status: 'pending', attempts: 0, instances: [] });
        expect(run.steps.b?.status).toBe('pending');
    });
});

describe('workflow plan: ordering and conditions', () => {
    it('starts a root before its dependent', () => {
        const spec = specOf([{ id: 'b', kind: 'agent', dependsOn: ['a'] }, { id: 'a', kind: 'agent' }]);
        const run = runOf(spec);
        const action = start(run, spec);
        expect(action.stepId).toBe('a');
        expect(planNextAction(spec, run, t0)).toEqual({ kind: 'none' });
    });

    it('skips a step whose condition is false', () => {
        const spec = specOf([{ id: 'only', kind: 'agent', when: 'inputs.enabled == true' }], {
            inputs: [{ key: 'enabled', type: 'boolean', default: false }],
        });
        const run = runOf(spec, { enabled: false });
        expect(planNextAction(spec, run, t0)).toEqual({ kind: 'skip', stepId: 'only', reason: 'Condition is false: inputs.enabled == true' });
    });

    it('skips a dependent of a failed step', () => {
        const spec = specOf([{ id: 'a', kind: 'agent' }, { id: 'b', kind: 'agent', dependsOn: ['a'] }]);
        const run = runOf(spec);
        run.steps.a!.status = 'failed';
        run.steps.a!.failure = { kind: 'step-failed', message: 'boom', stepId: 'a', at: t0.toISOString() };
        expect(planNextAction(spec, run, t0)).toEqual({ kind: 'skip', stepId: 'b', reason: 'Dependency "a" failed' });
    });
});

describe('workflow plan: fan-out', () => {
    it('expands one instance per array element', () => {
        const spec = specOf([{ id: 'migrate', kind: 'agent', fanOut: { over: 'inputs.packages', itemName: 'package' } }], {
            inputs: [{ key: 'packages', type: 'array', required: true }],
        });
        const run = runOf(spec, { packages: ['a', 'b'] });
        const action = start(run, spec);
        expect(action.instances.map((instance) => instance.key)).toEqual(['package[0]', 'package[1]']);
        expect(run.steps.migrate?.instances.map((instance) => instance.value)).toEqual(['a', 'b']);
    });

    it('aggregates fan-out outputs into an array', () => {
        const spec = specOf([{ id: 'migrate', kind: 'agent', fanOut: { over: 'inputs.packages' }, outputs: [{ key: 'result', type: 'string' }] }], {
            inputs: [{ key: 'packages', type: 'array', required: true }],
        });
        const run = runOf(spec, { packages: ['a', 'b'] });
        start(run, spec);
        applyInstanceResult(run, spec, 'migrate', 'item[0]', { status: 'succeeded', outputs: { result: 'one' } }, t0);
        applyInstanceResult(run, spec, 'migrate', 'item[1]', { status: 'succeeded', outputs: { result: 'two' } }, t0);
        expect(run.steps.migrate?.status).toBe('succeeded');
        expect(run.steps.migrate?.outputs).toEqual({ result: ['one', 'two'] });
    });
});

describe('workflow plan: joins', () => {
    const joinSpec = (policy: 'all' | 'any' | 'quorum', quorum = 1, onSkipped: 'wait' | 'continue' = 'wait') =>
        specOf([
            { id: 'a', kind: 'agent' },
            { id: 'b', kind: 'agent' },
            { id: 'sync', kind: 'join', dependsOn: ['a', 'b'], join: { policy, quorum, onSkipped } },
        ]);

    it('waits for all and then succeeds', () => {
        const spec = joinSpec('all');
        const run = runOf(spec);
        run.steps.a!.status = 'succeeded';
        run.steps.b!.status = 'running';
        expect(joinProgress(spec.steps[2]!, [run.steps.a!, run.steps.b!])).toMatchObject({ satisfied: false, possible: true });
        run.steps.b!.status = 'succeeded';
        expect(planNextAction(spec, run, t0)).toMatchObject({ kind: 'join', stepId: 'sync', status: 'succeeded' });
    });

    it('lets an any join continue after one success', () => {
        const spec = joinSpec('any');
        const run = runOf(spec);
        run.steps.a!.status = 'succeeded';
        run.steps.b!.status = 'failed';
        expect(joinProgress(spec.steps[2]!, [run.steps.a!, run.steps.b!])).toMatchObject({ satisfied: true });
    });

    it('counts fan-out instances as separate units', () => {
        const spec = specOf([
            { id: 'fan', kind: 'agent', fanOut: { over: 'inputs.items' } },
            { id: 'sync', kind: 'join', dependsOn: ['fan'], join: { policy: 'all' } },
        ], { inputs: [{ key: 'items', type: 'array' }] });
        const run = runOf(spec, { items: [1, 2] });
        start(run, spec);
        run.steps.fan!.instances[0]!.status = 'succeeded';
        run.steps.fan!.instances[1]!.status = 'succeeded';
        run.steps.fan!.status = 'succeeded';
        expect(joinProgress(spec.steps[1]!, [run.steps.fan!])).toMatchObject({ total: 2, quorum: 2, satisfied: true });
    });

    it('fails an all join that can never complete', () => {
        const spec = joinSpec('all', 1, 'wait');
        const run = runOf(spec);
        run.steps.a!.status = 'succeeded';
        run.steps.b!.status = 'skipped';
        expect(joinProgress(spec.steps[2]!, [run.steps.a!, run.steps.b!])).toMatchObject({ satisfied: false, possible: false });
        expect(planNextAction(spec, run, t0)).toMatchObject({ kind: 'join', status: 'failed' });
    });

    it('treats skipped upstream work as done when onSkipped is continue', () => {
        const spec = joinSpec('all', 1, 'continue');
        const run = runOf(spec);
        run.steps.a!.status = 'succeeded';
        run.steps.b!.status = 'skipped';
        expect(joinProgress(spec.steps[2]!, [run.steps.a!, run.steps.b!])).toMatchObject({ satisfied: true });
    });
});

describe('workflow plan: retries', () => {
    it('computes linear and exponential delays', () => {
        const linear = specOf([{ id: 'a', kind: 'agent', retry: { maxAttempts: 3, delaySeconds: 5, backoff: 'linear' } }]).steps[0]!;
        const exponential = specOf([{ id: 'a', kind: 'agent', retry: { maxAttempts: 3, delaySeconds: 5, backoff: 'exponential' } }]).steps[0]!;
        expect(retryDelayMs(linear, 1)).toBe(5_000);
        expect(retryDelayMs(linear, 2)).toBe(10_000);
        expect(retryDelayMs(exponential, 3)).toBe(20_000);
    });

    it('honours retryOn and never retries a human rejection', () => {
        const onlyRateLimit = specOf([{ id: 'a', kind: 'agent', retry: { maxAttempts: 3, retryOn: ['rate_limit'] } }]).steps[0]!;
        expect(retryAllowed(onlyRateLimit, 'rate_limit')).toBe(true);
        expect(retryAllowed(onlyRateLimit, 'step-failed')).toBe(false);
        const noFilter = specOf([{ id: 'a', kind: 'agent', retry: { maxAttempts: 3 } }]).steps[0]!;
        expect(retryAllowed(noFilter, 'step-failed')).toBe(true);
        expect(retryAllowed(noFilter, 'approval-rejected')).toBe(false);
    });

    it('schedules a retry and starts it only when due', () => {
        const spec = specOf([{ id: 'a', kind: 'agent', retry: { maxAttempts: 2, delaySeconds: 10, backoff: 'none' } }]);
        const run = runOf(spec);
        const action = start(run, spec);
        expect(action.instances[0]?.key).toBe('a');
        applyInstanceResult(run, spec, 'a', 'a', { status: 'failed', message: 'nope' }, t0);
        expect(run.steps.a?.status).toBe('retrying');
        expect(run.steps.a?.instances[0]?.nextAttemptAt).toBe(at(10).toISOString());
        expect(planNextAction(spec, run, at(5))).toEqual({ kind: 'none' });
        expect(planNextAction(spec, run, at(11))).toMatchObject({ kind: 'retry', stepId: 'a' });
    });

    it('retries a failed fan-out instance while its sibling is still running', () => {
        const spec = specOf(
            [{ id: 'fan', kind: 'agent', fanOut: { over: 'inputs.items' }, retry: { maxAttempts: 2, delaySeconds: 0 } }],
            { inputs: [{ key: 'items', type: 'array' }] },
        );
        const run = runOf(spec, { items: [1, 2] });
        start(run, spec);
        applyInstanceResult(run, spec, 'fan', 'item[0]', { status: 'failed', message: 'flaky' }, t0);
        expect(run.steps.fan?.status).toBe('running');
        expect(planNextAction(spec, run, t0)).toMatchObject({ kind: 'retry', stepId: 'fan', instances: [{ key: 'item[0]' }] });
    });
});

describe('workflow plan: approvals', () => {
    const approvalSpec = () =>
        specOf([{ id: 'signoff', kind: 'approval', approvals: [{ role: 'reviewer', quorum: 2 }] }]);

    it('gathers a quorum of distinct actors', () => {
        const spec = approvalSpec();
        const run = runOf(spec);
        const action = planNextAction(spec, run, t0);
        expect(action).toEqual({ kind: 'approval', stepId: 'signoff' });
        applyAction(run, spec, action, t0);

        expect(decideApproval(run, spec, 'signoff', { actor: 'sam', decision: 'approve' }, t0)).toMatchObject({ ok: true, changed: true, satisfied: false });
        expect(run.steps.signoff?.status).toBe('awaiting-approval');
        expect(decideApproval(run, spec, 'signoff', { actor: 'sam', decision: 'approve' }, t0)).toMatchObject({ ok: true, changed: false });
        expect(decideApproval(run, spec, 'signoff', { actor: 'alex', decision: 'approve' }, t0)).toMatchObject({ ok: true, changed: true, satisfied: true });
        expect(run.steps.signoff?.status).toBe('succeeded');
    });

    it('fails the step on a rejection', () => {
        const spec = approvalSpec();
        const run = runOf(spec);
        applyAction(run, spec, { kind: 'approval', stepId: 'signoff' }, t0);
        expect(decideApproval(run, spec, 'signoff', { actor: 'sam', decision: 'reject', comment: 'no' }, t0)).toMatchObject({ ok: true, satisfied: false });
        expect(run.steps.signoff?.status).toBe('failed');
        expect(run.steps.signoff?.failure?.kind).toBe('approval-rejected');
    });
});

describe('workflow plan: manual retry', () => {
    it('re-queues the failed instance with a new attempt and clears the run failure', () => {
        const spec = specOf([{ id: 'a', kind: 'agent' }]);
        const run = runOf(spec);
        start(run, spec);
        applyInstanceResult(run, spec, 'a', 'a', { status: 'failed', message: 'broke' }, t0);
        settleRun(run, spec, t0);
        expect(run.status).toBe('failed');

        const outcome = retryFailedRun(run, spec, 'sam', at(5));
        expect(outcome).toEqual({ ok: true, stepId: 'a' });
        expect(run.status).toBe('running');
        expect(run.failure).toBeNull();
        expect(run.steps.a?.status).toBe('retrying');
        expect(run.events.at(-1)?.type).toBe('run.retried');

        // The regular retry action bumps the attempt, so the new child job key cannot collide with the failed one.
        const action = planNextAction(spec, run, at(5));
        expect(action).toMatchObject({ kind: 'retry', stepId: 'a' });
        applyAction(run, spec, action, at(5));
        expect(run.steps.a?.instances[0]?.attempts).toBe(2);
    });

    it('returns the steps the failure skipped to pending, and refuses a run that did not fail', () => {
        const spec = specOf([
            { id: 'a', kind: 'agent' },
            { id: 'b', kind: 'agent', dependsOn: ['a'] },
        ]);
        const run = runOf(spec);
        start(run, spec);
        applyInstanceResult(run, spec, 'a', 'a', { status: 'failed', message: 'broke' }, t0);
        const skip = planNextAction(spec, run, t0);
        expect(skip).toMatchObject({ kind: 'skip', stepId: 'b' });
        applyAction(run, spec, skip, t0);
        settleRun(run, spec, t0);
        expect(run.status).toBe('failed');
        expect(run.steps.b?.status).toBe('skipped');

        expect(retryFailedRun(run, spec, null, at(5))).toMatchObject({ ok: true });
        expect(run.steps.b).toMatchObject({ status: 'pending', skippedReason: null });

        run.status = 'running';
        expect(retryFailedRun(run, spec, null, at(6))).toMatchObject({ ok: false });
    });
});

describe('workflow plan: single-step recovery', () => {
    /** a succeeds, b fails, the driver skips c and d, then the run settles as failed. */
    const failedAtB = () => {
        const spec = specOf([
            { id: 'a', kind: 'agent' },
            { id: 'b', kind: 'agent', dependsOn: ['a'] },
            { id: 'c', kind: 'agent', dependsOn: ['b'] },
            { id: 'd', kind: 'agent', dependsOn: ['c'] },
        ]);
        const run = runOf(spec);
        start(run, spec);
        succeed(run, spec, 'a');
        start(run, spec);
        applyInstanceResult(run, spec, 'b', 'b', { status: 'failed', message: 'broke' }, t0);
        // The driver skips the dependents chain, then the run settles as failed.
        for (let i = 0; i < 10; i += 1) {
            const action = planNextAction(spec, run, t0);
            if (action.kind !== 'skip') break;
            applyAction(run, spec, action, t0);
        }
        settleRun(run, spec, t0);
        return { spec, run };
    };

    it('retries only the failed step and reopens the steps the failure skipped', () => {
        const { spec, run } = failedAtB();
        expect(run.status).toBe('failed');
        expect(run.steps.c).toMatchObject({ status: 'skipped', skippedReason: 'Dependency "b" failed' });
        expect(run.steps.d).toMatchObject({ status: 'skipped', skippedReason: 'Dependency "c" did not run' });

        const outcome = retryStep(run, spec, 'b', 'sam', at(5));

        expect(outcome).toEqual({ ok: true, stepId: 'b' });
        expect(run.status).toBe('running');
        expect(run.failure).toBeNull();
        expect(run.steps.a?.status).toBe('succeeded');
        expect(run.steps.b).toMatchObject({ status: 'retrying', failure: null });
        expect(run.steps.c).toMatchObject({ status: 'pending', skippedReason: null });
        expect(run.steps.d).toMatchObject({ status: 'pending', skippedReason: null });
        expect(run.events.at(-1)?.type).toBe('run.retried');

        const action = planNextAction(spec, run, at(5));
        expect(action).toMatchObject({ kind: 'retry', stepId: 'b' });
        applyAction(run, spec, action, at(5));
        expect(run.steps.b?.instances[0]?.attempts).toBe(2);
    });

    it('refuses a step retry while the run is not failed, and an unknown step', () => {
        const spec = specOf([{ id: 'a', kind: 'agent' }]);
        const run = runOf(spec);
        start(run, spec);
        expect(retryStep(run, spec, 'a', null, t0)).toMatchObject({ ok: false });
        expect(retryStep(run, spec, 'missing', null, t0)).toMatchObject({ ok: false });
    });

    it('skips the failed step with the operator reason and lets the next step advance', () => {
        const spec = specOf([
            { id: 'a', kind: 'agent' },
            { id: 'b', kind: 'agent', dependsOn: ['a'] },
            { id: 'c', kind: 'agent', dependsOn: ['b'] },
        ]);
        const run = runOf(spec);
        start(run, spec);
        succeed(run, spec, 'a');
        start(run, spec);
        applyInstanceResult(run, spec, 'b', 'b', { status: 'failed', message: 'broke' }, t0);
        // c is still pending, so the run has not settled as failed yet.
        expect(run.status).toBe('running');

        const outcome = skipStep(run, spec, 'b', 'upstream is down', 'sam', at(5));

        expect(outcome).toEqual({ ok: true, stepId: 'b' });
        expect(run.status).toBe('running');
        expect(run.failure).toBeNull();
        expect(run.steps.b).toMatchObject({ status: 'skipped', skippedReason: 'upstream is down', failure: null });
        expect(run.steps.b?.instances.every((instance) => instance.status === 'skipped')).toBe(true);
        expect(run.steps.a?.status).toBe('succeeded');

        const action = planNextAction(spec, run, at(5));
        expect(action).toEqual({ kind: 'skip', stepId: 'c', reason: expect.stringContaining('Dependency "b"') });
        applyAction(run, spec, action, at(5));
        settleRun(run, spec, at(5));
        expect(run.status).toBe('succeeded');
    });

    it('refuses to skip a step that did not fail', () => {
        const spec = specOf([{ id: 'a', kind: 'agent' }]);
        const run = runOf(spec);
        start(run, spec);
        expect(skipStep(run, spec, 'a', null, null, t0)).toMatchObject({ ok: false, reason: expect.stringContaining('not failed') });
    });
});

describe('workflow plan: artifacts and gates', () => {
    it('passes a declared output forward as an artifact', () => {
        const spec = specOf(
            [
                { id: 'review', kind: 'agent', outputs: [{ key: 'summary', type: 'string' }] },
                { id: 'publish', kind: 'agent', dependsOn: ['review'] },
            ],
            { artifacts: [{ key: 'report', type: 'string', from: { step: 'review', output: 'summary' } }] },
        );
        const run = runOf(spec);
        start(run, spec);
        succeed(run, spec, 'review', { summary: 'looks good' });
        expect(run.artifacts).toEqual({ report: 'looks good' });
        expect(run.steps.review?.outputs).toEqual({ summary: 'looks good' });
    });

    it('reports an unapproved approval and a failed publish check', () => {
        const spec = specOf(
            [
                { id: 'signoff', kind: 'approval', approvals: [{ role: 'reviewer' }] },
                { id: 'verify', kind: 'check' },
                { id: 'publish', kind: 'agent', dependsOn: ['signoff'] },
            ],
            { publishGate: { requiresApproval: true, checks: ['verify'] } },
        );
        const run = runOf(spec);
        run.steps.verify!.status = 'succeeded';
        run.checks.verify = false;
        const codes = gateBlockersFor(run, spec, t0).map((blocker) => blocker.code);
        expect(codes).toContain('approval-required');
        expect(codes).toContain('check-failed');
        expect(codes).toContain('publish-approval');
    });

    it('does not block on outputs or approvals from a branch skipped by its condition', () => {
        const spec = specOf(
            [
                { id: 'signoff', kind: 'approval', when: 'inputs.needed == true', approvals: [{ role: 'reviewer' }] },
                { id: 'work', kind: 'agent', dependsOn: ['signoff'], outputs: [{ key: 'result', type: 'string' }] },
            ],
            {
                inputs: [{ key: 'needed', type: 'boolean', default: false }],
                publishGate: { requiresApproval: true, checks: [] },
            },
        );
        const run = runOf(spec, { needed: false });
        run.steps.signoff!.status = 'skipped';
        run.steps.work!.status = 'skipped';
        settleRun(run, spec, t0);
        expect(run.gateBlockers).toEqual([]);
        expect(run.status).toBe('succeeded');
    });
});

describe('workflow plan: failure, compensation and SLA', () => {
    it('runs compensation after a failed step and keeps the original failure', () => {
        const spec = specOf(
            [
                { id: 'main', kind: 'agent' },
                { id: 'rollback', kind: 'compensation', dependsOn: ['main'] },
            ],
            { onFailure: { compensations: [{ on: ['step-failed'], steps: ['rollback'] }] } },
        );
        const run = runOf(spec);
        start(run, spec);
        applyInstanceResult(run, spec, 'main', 'main', { status: 'failed', message: 'broke' }, t0);
        settleRun(run, spec, t0);
        expect(run.status).toBe('compensating');
        expect(run.compensation).toMatchObject({ status: 'running', steps: ['rollback'] });

        expect(planNextAction(spec, run, t0)).toMatchObject({ kind: 'start', stepId: 'rollback' });
        applyAction(run, spec, { kind: 'start', stepId: 'rollback', instances: [{ key: 'rollback', index: 0, value: null }] }, t0);
        applyInstanceResult(run, spec, 'rollback', 'rollback', { status: 'succeeded' }, t0);
        settleRun(run, spec, t0);
        expect(run.status).toBe('failed');
        expect(run.compensation).toMatchObject({ status: 'succeeded' });
    });

    it('turns an overdue SLA into a timeout failure', () => {
        const spec = specOf([{ id: 'slow', kind: 'agent' }], { sla: { durationSeconds: 10 } });
        const run = runOf(spec);
        const status = applySla(run, spec, at(11));
        expect(status).toMatchObject({ state: 'overdue', overdue: true });
        expect(run.failure?.kind).toBe('timeout');
        expect(run.status).toBe('timed-out');
    });

    it('reads sub-workflow references from metadata', () => {
        const spec = specOf([{ id: 'deploy', kind: 'agent' }], {
            metadata: { subWorkflows: { deploy: { scope: 'github:acme/app', key: 'release', version: 3 }, other: 'plain' } },
        });
        expect(subWorkflowRef(spec, 'deploy')).toEqual({ scope: 'github:acme/app', key: 'release', version: 3 });
        expect(subWorkflowRef(spec, 'other')).toEqual({ scope: null, key: 'plain', version: null });
        expect(subWorkflowRef(spec, 'missing')).toBeNull();
    });
});
