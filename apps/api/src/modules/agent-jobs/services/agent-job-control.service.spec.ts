import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentJobControlService, MAX_REPLAYS_PER_JOB } from './agent-job-control.service';

const baseJob = {
    id: 'job-1',
    state: 'QUEUED',
    paused: false,
    pausedAt: null,
    priority: 0,
    trigger: 'manual',
    repositoryFullName: 'acme/app',
    sourcePlugin: 'github',
    sourceScope: 'acme/app',
    codePlugin: 'github',
    issueNumber: 7,
    issueTitle: 'Fix it',
    issueUrl: null,
    baseRef: 'main',
    baseSha: null,
    prompt: null,
    ownerId: null,
    agentProvider: 'copilotcli',
    agentModel: null,
    policySnapshot: { agentProvider: 'copilotcli' },
    target: { kind: 'issue' },
    targetType: 'issue',
    role: 'issue_solver',
    triggerRequest: 'please fix',
    timeoutSeconds: 900,
    linkedRefs: [],
    mentionedHandles: [],
};

function createControl() {
    const jobsRepository = {
        patch: vi.fn(async (_id: string, values: Record<string, unknown>) => ({ ...baseJob, ...values })),
        countReplays: vi.fn().mockResolvedValue(0),
    };
    const jobs = {
        getJobOrThrow: vi.fn().mockResolvedValue(baseJob),
        createJob: vi.fn().mockResolvedValue({ job: { ...baseJob, id: 'job-2' }, created: true }),
        retry: vi.fn().mockResolvedValue({ job: { ...baseJob, id: 'job-2', policySnapshot: { agentProvider: 'copilotcli' } }, created: true }),
        requeueWithNote: vi.fn().mockResolvedValue(true),
    };
    const orchestrator = { say: vi.fn().mockResolvedValue(undefined) };
    const events = { record: vi.fn().mockResolvedValue({}) };
    const checkpoints = { forResume: vi.fn().mockResolvedValue({ checkpoint: { id: 'c1', step: 4 }, envelope: { step: 4 } }), latest: vi.fn().mockResolvedValue(null) };
    const service = new AgentJobControlService(jobsRepository as never, jobs as never, orchestrator as never, events as never, checkpoints as never);
    return { service, jobsRepository, jobs, orchestrator, events, checkpoints };
}

describe('AgentJobControlService', () => {
    beforeEach(() => vi.clearAllMocks());

    it('sets a priority and records what changed', async () => {
        const { service, jobsRepository, events } = createControl();
        await service.setPriority('job-1', 5, 'alice');
        expect(jobsRepository.patch).toHaveBeenCalledWith('job-1', { priority: 5 });
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.priority_changed', expect.objectContaining({ payload: { actor: 'alice', from: 0, to: 5 } }));
    });

    it('pauses a QUEUED job without touching its state: the scheduler simply skips it', async () => {
        const { service, jobsRepository, orchestrator, events } = createControl();
        await service.pause('job-1', 'freeze deploys', 'alice');

        expect(jobsRepository.patch).toHaveBeenCalledWith('job-1', { paused: true, pausedAt: expect.any(Date) });
        expect(orchestrator.say).not.toHaveBeenCalled();
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.paused', expect.objectContaining({ message: expect.stringContaining('will not be claimed until resumed') }));
    });

    it('asks a RUNNING agent to stop safely and does not claim it stopped', async () => {
        const { service, jobs, jobsRepository, orchestrator, events } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'RUNNING' });

        await service.pause('job-1', undefined, 'alice');

        expect(jobsRepository.patch).toHaveBeenCalledWith('job-1', { paused: true, pausedAt: expect.any(Date) });
        // The running worker is not stopped or frozen: it is only told.
        expect(orchestrator.say).toHaveBeenCalledWith(expect.objectContaining({ toJobId: 'job-1', kind: 'hold', body: expect.stringContaining('Start no new tool call') }), 'alice');
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.pause_requested', expect.objectContaining({ level: 'warn', message: expect.stringContaining('stops between tool calls') }));
    });

    it('refuses to pause a finished job', async () => {
        const { service, jobs } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'SUCCEEDED' });
        await expect(service.pause('job-1', undefined, 'alice')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('resumes a running job without re-queuing it', async () => {
        const { service, jobs, jobsRepository, events } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'RUNNING', paused: true });

        await service.resume('job-1', 'alice');

        expect(jobsRepository.patch).toHaveBeenCalledWith('job-1', { paused: false, pausedAt: null });
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.resumed', expect.objectContaining({ message: expect.stringContaining('continues its turn'), payload: expect.objectContaining({ wasRunning: true }) }));
        expect(jobsRepository.patch.mock.calls[0][1]).not.toHaveProperty('state');
    });

    it('resumes a queued job so it can be claimed again', async () => {
        const { service, jobs, events } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, paused: true });
        await service.resume('job-1', 'alice');
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.resumed', expect.objectContaining({ message: expect.stringContaining('claimable again') }));
    });

    it('steers a non-terminal job through coordination and records an event', async () => {
        const { service, jobs, orchestrator, events } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'RUNNING' });

        await service.steer('job-1', 'use the v2 API', 'warning', 'alice');

        expect(orchestrator.say).toHaveBeenCalledWith({ toJobId: 'job-1', scope: 'github:acme/app', body: 'use the v2 API', kind: 'warning' }, 'alice');
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.steered', expect.objectContaining({ payload: { actor: 'alice', kind: 'warning', textLength: 14 } }));
    });

    it('refuses to steer a finished job', async () => {
        const { service, jobs } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'FAILED' });
        await expect(service.steer('job-1', 'anything', 'note', 'alice')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('replays a finished job from its task and policy, marked as a replay (no filesystem restore)', async () => {
        const { service, jobs, events } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'SUCCEEDED', priority: 3 });

        const result = await service.replay('job-1', 'alice', 'try again with v2');

        expect(result.created).toBe(true);
        const input = jobs.createJob.mock.calls[0][0];
        expect(input).toMatchObject({
            repositoryFullName: 'acme/app',
            issueNumber: 7,
            trigger: 'retry',
            triggerActor: 'alice',
            priority: 3,
            prompt: null,
            triggerRequest: 'please fix\n\ntry again with v2',
            idempotencyKey: 'replay:job-1:1',
        });
        expect(input.policySnapshot).toMatchObject({ agentProvider: 'copilotcli', replayedFromJobId: 'job-1' });
        expect(input.target).toMatchObject({ kind: 'issue', replayedFromJobId: 'job-1' });
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.replayed', expect.objectContaining({ message: expect.stringContaining('no filesystem state was restored') }));
    });

    it('caps replays of the same job', async () => {
        const { service, jobs, jobsRepository } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'SUCCEEDED' });
        jobsRepository.countReplays.mockResolvedValue(MAX_REPLAYS_PER_JOB);

        await expect(service.replay('job-1', 'alice')).rejects.toBeInstanceOf(BadRequestException);
        expect(jobs.createJob).not.toHaveBeenCalled();
    });

    it('refuses to replay a job that is still running', async () => {
        const { service, jobs } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'RUNNING' });
        await expect(service.replay('job-1', 'alice')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('retries the same job from its checkpoint instead of creating a new one', async () => {
        const { service, jobs, jobsRepository, checkpoints, events } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'FAILED' });

        const result = await service.retry('job-1', 'alice', { resumeFromCheckpoint: { checkpointId: 'c1' } });

        expect(checkpoints.forResume).toHaveBeenCalledWith('job-1', 'c1', expect.objectContaining({ id: 'job-1' }));
        expect(jobsRepository.patch).toHaveBeenCalledWith('job-1', {
            policySnapshot: { agentProvider: 'copilotcli', resumeFromCheckpoint: { jobId: 'job-1', checkpointId: 'c1', step: 4 } },
        });
        expect(jobsRepository.patch).toHaveBeenCalledWith('job-1', { nextAttemptAt: null });
        expect(jobs.requeueWithNote).toHaveBeenCalledWith(expect.objectContaining({ id: 'job-1' }), ['FAILED'], expect.stringContaining('Continue'), expect.any(String));
        expect(events.record).toHaveBeenCalledWith('job-1', 'job.retry_requested', expect.objectContaining({ payload: expect.objectContaining({ checkpoint: 'c1' }) }));
        expect(result.created).toBe(false);
        expect(result.job.id).toBe('job-1');
    });

    it('replays from a checkpoint with the same provenance in the policy snapshot', async () => {
        const { service, jobs, checkpoints } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'SUCCEEDED' });

        await service.replay('job-1', 'alice', undefined, { checkpointId: 'c1' });

        expect(checkpoints.forResume).toHaveBeenCalledTimes(1);
        expect(jobs.createJob.mock.calls[0][0].policySnapshot).toMatchObject({ resumeFromCheckpoint: { jobId: 'job-1', checkpointId: 'c1', step: 4 } });
    });

    it('creates nothing when the checkpoint cannot be resumed', async () => {
        const { service, jobs, checkpoints } = createControl();
        jobs.getJobOrThrow.mockResolvedValue({ ...baseJob, state: 'FAILED' });
        checkpoints.forResume.mockRejectedValue(new BadRequestException('this checkpoint is stale'));

        await expect(service.retry('job-1', 'alice', { resumeFromCheckpoint: { checkpointId: 'c1' } })).rejects.toBeInstanceOf(BadRequestException);
        expect(jobs.requeueWithNote).not.toHaveBeenCalled();
    });
});
