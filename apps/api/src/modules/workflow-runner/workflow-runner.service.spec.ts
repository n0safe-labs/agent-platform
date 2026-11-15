import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { workflowSpecSchema } from '@agent-platform/api-contracts';
import type { WorkflowSpec } from '@agent-platform/api-contracts';
import type { CreateAgentJobInput } from '@/modules/agent-jobs/services/agent-jobs.service';
import { WorkflowRunnerService } from './workflow-runner.service';

const scope = 'global';

const specOf = (steps: Array<Record<string, unknown>>, over: Record<string, unknown> = {}): WorkflowSpec =>
    workflowSpecSchema.parse({ id: 'demo', name: 'Demo', version: 1, trigger: { kind: 'manual' }, steps, ...over });

const source = { sourcePlugin: 'github', repositoryFullName: 'acme/app', issueNumber: 7, issueTitle: 'Work' };

class FakeDocuments {
    rows: Array<{ kind: string; scope: string; key: string; version: number; data: Record<string, unknown>; updatedAt: string }> = [];
    private seq = 0;

    private view(row: (typeof this.rows)[number]) {
        return {
            id: `doc-${++this.seq}`,
            kind: row.kind,
            scope: row.scope,
            key: row.key,
            version: row.version,
            data: JSON.parse(JSON.stringify(row.data)) as Record<string, unknown>,
            createdBy: null,
            createdAt: row.updatedAt,
            updatedAt: row.updatedAt,
        };
    }

    async get(kind: string, docScope: string, key: string, version?: number) {
        const rows = this.rows.filter((row) => row.kind === kind && row.scope === docScope && row.key === key);
        const row = version ? rows.find((entry) => entry.version === version) : rows.at(-1);
        if (!row) throw new NotFoundException(`No ${kind} ${key}`);
        return this.view(row);
    }

    async put(kind: string, docScope: string, key: string, data: Record<string, unknown>) {
        const version = Math.max(0, ...this.rows.filter((row) => row.kind === kind && row.scope === docScope && row.key === key).map((row) => row.version)) + 1;
        const row = { kind, scope: docScope, key, version, data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>, updatedAt: new Date().toISOString() };
        this.rows.push(row);
        return this.view(row);
    }

    async list(kind?: string, docScope?: string) {
        const latest = new Map<string, (typeof this.rows)[number]>();
        for (const row of this.rows) {
            if (kind && row.kind !== kind) continue;
            if (docScope && row.scope !== docScope) continue;
            const address = `${row.kind}\0${row.scope}\0${row.key}`;
            const current = latest.get(address);
            if (!current || row.version > current.version) latest.set(address, row);
        }
        return [...latest.values()].map((row) => this.view(row));
    }
}

class FakeJobs {
    entries = new Map<string, { id: string; state: string; failureMessage: string | null; events: Array<{ type: string; payload: Record<string, unknown> }> }>();
    inputs: CreateAgentJobInput[] = [];
    canceled: string[] = [];
    private seq = 0;

    async createJob(input: CreateAgentJobInput) {
        const id = `job-${++this.seq}`;
        this.entries.set(id, { id, state: 'QUEUED', failureMessage: null, events: [] });
        this.inputs.push(input);
        return { job: { id, state: 'QUEUED' }, created: true };
    }

    async getJobOrThrow(id: string) {
        const entry = this.entries.get(id);
        if (!entry) throw new NotFoundException(`No job ${id}`);
        return { id: entry.id, state: entry.state, failureMessage: entry.failureMessage };
    }

    async getEvents(id: string) {
        return this.entries.get(id)?.events ?? [];
    }

    async cancel(id: string, reason?: string) {
        const entry = this.entries.get(id);
        this.canceled.push(id);
        if (!entry) return { id, state: 'CANCELLED' };
        if (!['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(entry.state)) {
            entry.state = 'CANCELLED';
            entry.failureMessage = reason ?? null;
        }
        return { id, state: entry.state };
    }

    succeed(id: string, outputs: Record<string, unknown> = {}) {
        const entry = this.entries.get(id)!;
        entry.state = 'SUCCEEDED';
        entry.events.push({ type: 'job.result', payload: { outputs } });
    }

    fail(id: string, message = 'boom') {
        const entry = this.entries.get(id)!;
        entry.state = 'FAILED';
        entry.failureMessage = message;
    }

    lastJobId(): string {
        return `job-${this.seq}`;
    }
}

const setup = async (spec: WorkflowSpec, key = 'demo') => {
    const documents = new FakeDocuments();
    const jobs = new FakeJobs();
    await documents.put('workflow', scope, key, spec as unknown as Record<string, unknown>);
    const service = new WorkflowRunnerService(documents as never, jobs as never);
    return { documents, jobs, service };
};

const startRun = async (
    service: WorkflowRunnerService,
    extra: Record<string, unknown> = {},
) =>
    await service.start({
        workflow: { scope, key: 'demo' },
        source,
        ...extra,
    });

describe('WorkflowRunnerService', () => {
    it('starts a pinned run and creates one child job for a root step', async () => {
        const spec = specOf([{ id: 'work', kind: 'agent', prompt: 'Do the work', outputs: [{ key: 'summary', type: 'string' }] }], {
            artifacts: [{ key: 'report', type: 'string', from: { step: 'work', output: 'summary' } }],
        });
        const { documents, jobs, service } = await setup(spec);

        const run = await startRun(service);

        expect(run.status).toBe('running');
        expect(run.workflow).toMatchObject({ key: 'demo', version: 1, specId: 'demo' });
        expect(run.steps.work).toMatchObject({ status: 'running', attempts: 1 });
        expect(jobs.inputs).toHaveLength(1);
        expect(jobs.inputs[0]).toMatchObject({
            repositoryFullName: 'acme/app',
            sourcePlugin: 'github',
            issueNumber: 7,
            prompt: expect.stringContaining('Do the work'),
            idempotencyKey: `workflow:${run.id}:work:work:1`,
        });
        expect(run.events.map((event) => event.type)).toEqual(expect.arrayContaining(['run.started', 'step.started', 'job.started']));
        expect(new Set(documents.rows.filter((row) => row.kind === 'workflow-run').map((row) => row.key)).size).toBe(1);
    });

    it('pages the run event log by sequence number', async () => {
        const spec = specOf([{ id: 'work', kind: 'agent' }]);
        const { service } = await setup(spec);
        const run = await startRun(service);

        const first = await service.listEvents(scope, run.id, 0, 2);
        expect(first.events).toHaveLength(2);
        expect(first.nextAfter).toBe(first.events[1]?.seq);
        expect(first.hasMore).toBe(true);

        const rest = await service.listEvents(scope, run.id, first.nextAfter);
        expect(rest.events.length).toBeGreaterThan(0);
        expect(rest.events.every((event) => event.seq > first.nextAfter)).toBe(true);
        expect(rest.hasMore).toBe(false);
    });

    it('completes from a polled child job and forwards its artifact', async () => {
        const spec = specOf([{ id: 'work', kind: 'agent', outputs: [{ key: 'summary', type: 'string' }] }], {
            artifacts: [{ key: 'report', type: 'string', from: { step: 'work', output: 'summary' } }],
        });
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        jobs.succeed(jobs.lastJobId(), { summary: 'looks good' });
        const updated = await service.poll(scope, run.id);

        expect(updated.status).toBe('succeeded');
        expect(updated.steps.work?.outputs).toEqual({ summary: 'looks good' });
        expect(updated.artifacts).toEqual({ report: 'looks good' });
    });

    it('accepts a child event with explicit outputs', async () => {
        const spec = specOf([{ id: 'work', kind: 'agent', outputs: [{ key: 'summary', type: 'string' }] }]);
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);
        const jobId = jobs.lastJobId();

        const updated = await service.onJobEvent(scope, run.id, { jobId, state: 'SUCCEEDED', outputs: { summary: 'event' } });

        expect(updated.status).toBe('succeeded');
        expect(updated.steps.work?.outputs).toEqual({ summary: 'event' });
    });

    it('waits for an approval and finishes when the quorum is met', async () => {
        const spec = specOf(
            [
                { id: 'work', kind: 'agent' },
                { id: 'signoff', kind: 'approval', dependsOn: ['work'], approvals: [{ role: 'reviewer', quorum: 1 }] },
            ],
            { publishGate: { requiresApproval: true, checks: [] } },
        );
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        jobs.succeed(jobs.lastJobId());
        const waiting = await service.onJobEvent(scope, run.id, { jobId: jobs.lastJobId(), state: 'SUCCEEDED' });
        expect(waiting.status).toBe('waiting-approval');
        expect(waiting.steps.signoff?.status).toBe('awaiting-approval');

        const done = await service.decideApproval(scope, run.id, 'signoff', { actor: 'sam', decision: 'approve' });
        expect(done.status).toBe('succeeded');
        expect(done.steps.signoff?.status).toBe('succeeded');
    });

    it('does not start a dependent step while paused, and resumes it', async () => {
        const spec = specOf([{ id: 'a', kind: 'agent' }, { id: 'b', kind: 'agent', dependsOn: ['a'] }]);
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        await service.pause(scope, run.id, 'maintenance');
        jobs.succeed(jobs.lastJobId());
        const paused = await service.onJobEvent(scope, run.id, { jobId: jobs.lastJobId(), state: 'SUCCEEDED' });
        expect(paused.status).toBe('paused');
        expect(paused.steps.b?.status).toBe('pending');
        expect(jobs.inputs).toHaveLength(1);

        const resumed = await service.resume(scope, run.id, 'sam');
        expect(resumed.status).toBe('running');
        expect(resumed.steps.b?.status).toBe('running');
        expect(jobs.inputs).toHaveLength(2);
    });

    it('keeps the pinned spec version after the workflow document changes', async () => {
        const v1 = specOf([{ id: 'a', kind: 'agent', prompt: 'first-old' }, { id: 'b', kind: 'agent', dependsOn: ['a'], prompt: 'second-old' }]);
        const v2 = specOf([{ id: 'a', kind: 'agent', prompt: 'first-new' }, { id: 'b', kind: 'agent', dependsOn: ['a'], prompt: 'second-new' }]);
        const { documents, jobs, service } = await setup(v1);
        const run = await startRun(service);

        await documents.put('workflow', scope, 'demo', v2 as unknown as Record<string, unknown>);
        jobs.succeed(jobs.lastJobId());
        const updated = await service.poll(scope, run.id);

        expect(updated.workflow.version).toBe(1);
        expect(updated.spec.steps[1]?.prompt).toBe('second-old');
        expect(jobs.inputs[1]?.prompt).toContain('second-old');
        expect(jobs.inputs[1]?.prompt).not.toContain('second-new');
    });

    it('fans out, joins the instances and starts the next step', async () => {
        const spec = specOf(
            [
                { id: 'fan', kind: 'agent', fanOut: { over: 'inputs.packages' }, outputs: [{ key: 'result', type: 'string' }] },
                { id: 'sync', kind: 'join', dependsOn: ['fan'], join: { policy: 'all' } },
                { id: 'done', kind: 'agent', dependsOn: ['sync'] },
            ],
            { inputs: [{ key: 'packages', type: 'array', required: true }] },
        );
        const { jobs, service } = await setup(spec);
        const run = await startRun(service, { inputs: { packages: ['a', 'b'] } });

        expect(jobs.inputs).toHaveLength(2);
        await service.handleChildEvent({ jobId: 'job-1', state: 'SUCCEEDED', outputs: { result: 'one' } });
        const afterOne = await service.handleChildEvent({ jobId: 'job-2', state: 'SUCCEEDED', outputs: { result: 'two' } });

        expect(afterOne?.steps.fan?.status).toBe('succeeded');
        expect(afterOne?.steps.fan?.outputs).toEqual({ result: ['one', 'two'] });
        expect(afterOne?.steps.done?.status).toBe('running');
        expect(jobs.inputs).toHaveLength(3);

        jobs.succeed(jobs.lastJobId());
        const completed = await service.poll(scope, run.id);
        expect(completed.status).toBe('succeeded');
    });

    it('retries a failed step and then succeeds', async () => {
        const spec = specOf([{ id: 'work', kind: 'agent', retry: { maxAttempts: 2, delaySeconds: 0 } }]);
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        const retried = await service.onJobEvent(scope, run.id, { jobId: 'job-1', state: 'FAILED', message: 'flaky' });
        expect(retried.status).toBe('running');
        expect(retried.attempts).toBe(2);
        expect(jobs.inputs).toHaveLength(2);

        jobs.succeed(jobs.lastJobId());
        const completed = await service.poll(scope, run.id);
        expect(completed.status).toBe('succeeded');
    });

    it('re-queues the failed step on an operator retry', async () => {
        const spec = specOf([{ id: 'work', kind: 'agent' }]);
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        const failed = await service.onJobEvent(scope, run.id, { jobId: 'job-1', state: 'FAILED', message: 'broke' });
        expect(failed.status).toBe('failed');

        const retried = await service.retry(scope, run.id, 'sam');
        expect(retried.status).toBe('running');
        expect(retried.failure).toBeNull();
        expect(retried.steps.work).toMatchObject({ status: 'running', attempts: 2 });
        expect(jobs.inputs).toHaveLength(2);
        expect(jobs.inputs[1]?.idempotencyKey).toBe(`workflow:${run.id}:work:work:2`);
        expect(retried.events.map((event) => event.type)).toEqual(expect.arrayContaining(['run.retried', 'step.retried']));

        jobs.succeed(jobs.lastJobId());
        const completed = await service.poll(scope, run.id);
        expect(completed.status).toBe('succeeded');
    });

    it('re-queues only the failed step on a single-step retry', async () => {
        const spec = specOf([
            { id: 'a', kind: 'agent' },
            { id: 'b', kind: 'agent', dependsOn: ['a'] },
            { id: 'c', kind: 'agent', dependsOn: ['b'] },
        ]);
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        jobs.succeed('job-1');
        await service.poll(scope, run.id);
        jobs.fail('job-2', 'broke');
        const failed = await service.poll(scope, run.id);
        expect(failed.status).toBe('failed');
        expect(failed.steps.c?.status).toBe('skipped');

        const retried = await service.retryStep(scope, run.id, 'b', 'sam');
        expect(retried.status).toBe('running');
        expect(retried.failure).toBeNull();
        expect(retried.steps.b).toMatchObject({ status: 'running', attempts: 2 });
        expect(retried.steps.a?.status).toBe('succeeded');
        expect(retried.steps.c?.status).toBe('pending');
        expect(jobs.inputs).toHaveLength(3);
        expect(jobs.inputs[2]?.idempotencyKey).toBe(`workflow:${run.id}:b:b:2`);

        jobs.succeed(jobs.lastJobId());
        await service.poll(scope, run.id);
        jobs.succeed(jobs.lastJobId());
        const completed = await service.poll(scope, run.id);
        expect(completed.status).toBe('succeeded');
    });

    it('skips a failed step with the operator reason and finishes the run', async () => {
        const spec = specOf([
            { id: 'work', kind: 'agent' },
            { id: 'after', kind: 'agent', dependsOn: ['work'] },
        ]);
        const { service } = await setup(spec);
        const run = await startRun(service);

        const failed = await service.onJobEvent(scope, run.id, { jobId: 'job-1', state: 'FAILED', message: 'broke' });
        expect(failed.status).toBe('failed');

        const skipped = await service.skipStep(scope, run.id, 'work', 'upstream is down', 'sam');
        expect(skipped.status).toBe('succeeded');
        expect(skipped.failure).toBeNull();
        expect(skipped.steps.work).toMatchObject({ status: 'skipped', skippedReason: 'upstream is down' });
        expect(skipped.steps.after).toMatchObject({ status: 'skipped' });
        expect(skipped.events.map((event) => event.type)).toEqual(expect.arrayContaining(['step.skipped', 'run.continued', 'run.succeeded']));
    });

    it('duplicates the pinned spec into a new workflow document', async () => {
        const v1 = specOf([{ id: 'a', kind: 'agent', prompt: 'original' }]);
        const { documents, service } = await setup(v1);
        const run = await startRun(service);
        await documents.put('workflow', scope, 'demo', specOf([{ id: 'a', kind: 'agent', prompt: 'changed' }]) as unknown as Record<string, unknown>);

        const copy = await service.duplicate(scope, run.id, { scope: 'global', key: 'demo-copy', name: 'Demo copy' });

        expect(copy).toMatchObject({ kind: 'workflow', scope: 'global', key: 'demo-copy', version: 1 });
        const stored = await documents.get('workflow', 'global', 'demo-copy');
        expect(stored.data.name).toBe('Demo copy');
        expect((stored.data.steps as Array<{ prompt?: string }>)[0]?.prompt).toBe('original');
        await expect(service.duplicate(scope, run.id, { scope: 'global', key: 'demo-copy' })).rejects.toThrow(/already exists/);
    });

    it('compensates a failed run with the declared compensation step', async () => {
        const spec = specOf(
            [
                { id: 'main', kind: 'agent' },
                { id: 'rollback', kind: 'compensation', dependsOn: ['main'] },
            ],
            { onFailure: { compensations: [{ on: ['step-failed'], steps: ['rollback'] }] } },
        );
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        const compensating = await service.onJobEvent(scope, run.id, { jobId: 'job-1', state: 'FAILED', message: 'broke' });
        expect(compensating.status).toBe('compensating');
        expect(compensating.compensation).toMatchObject({ status: 'running', steps: ['rollback'] });
        expect(jobs.inputs).toHaveLength(2);

        jobs.succeed(jobs.lastJobId());
        const failed = await service.poll(scope, run.id);
        expect(failed.status).toBe('failed');
        expect(failed.compensation).toMatchObject({ status: 'succeeded' });
    });

    it('runs a sub-workflow and passes its artifacts forward', async () => {
        const child = specOf(
            [{ id: 'build', kind: 'agent', outputs: [{ key: 'url', type: 'string' }] }],
            { id: 'child', name: 'Child', artifacts: [{ key: 'url', type: 'string', from: { step: 'build', output: 'url' } }] },
        );
        const parent = specOf(
            [{ id: 'deploy', kind: 'agent', outputs: [{ key: 'url', type: 'string' }] }],
            { metadata: { subWorkflows: { deploy: { scope, key: 'child' } } } },
        );
        const { documents, jobs, service } = await setup(parent);
        await documents.put('workflow', scope, 'child', child as unknown as Record<string, unknown>);

        const run = await startRun(service);
        expect(jobs.inputs).toHaveLength(1);
        expect(new Set(documents.rows.filter((row) => row.kind === 'workflow-run').map((row) => row.key)).size).toBe(2);

        jobs.succeed('job-1', { url: 'https://example.test/pr/1' });
        const completed = await service.poll(scope, run.id);

        expect(completed.status).toBe('succeeded');
        expect(completed.steps.deploy?.outputs).toEqual({ url: 'https://example.test/pr/1' });
        expect(completed.artifacts).toEqual({ url: 'https://example.test/pr/1' });
    });

    it('records an external check result and cancels its child job', async () => {
        const spec = specOf([{ id: 'verify', kind: 'check' }]);
        const { jobs, service } = await setup(spec);
        const run = await startRun(service);

        const completed = await service.recordCheck(scope, run.id, 'verify', true);

        expect(completed.status).toBe('succeeded');
        expect(completed.checks.verify).toBe(true);
        expect(jobs.canceled).toContain('job-1');
    });

    it('rejects a run with a missing required input', async () => {
        const spec = specOf([{ id: 'work', kind: 'agent' }], { inputs: [{ key: 'repository', type: 'string', required: true }] });
        const { service } = await setup(spec);
        await expect(startRun(service)).rejects.toThrow(/Invalid workflow inputs/);
    });
});
