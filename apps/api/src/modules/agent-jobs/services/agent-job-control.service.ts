import { BadRequestException, Injectable } from '@nestjs/common';
import { AgentCheckpointsService } from './agent-checkpoints.service';
import { AgentJobEventsService } from './agent-job-events.service';
import { AgentJobsService, type CreateAgentJobInput } from './agent-jobs.service';
import { OrchestratorService } from './orchestrator.service';
import { projectScope } from './shared-memory.service';
import { AgentJobsRepository, type AgentJob } from '../repositories/agent-jobs.repository';
import { WORKER_STATES, isTerminal } from '../interfaces/agent-job-state';
import type { AgentRole } from '../utils/roles';

/** A task can only be replayed this many times; a replay is a new run, not an infinite loop. */
export const MAX_REPLAYS_PER_JOB = 5;

/** What a run continues from when a person picks one of its checkpoints. */
export interface ResumeSelection {
    checkpointId: string;
}

/**
 * Person-driven control of a job: priority, pause/resume, steering, replay and continuing from a checkpoint. Nothing here
 * pretends a checkpoint is a filesystem snapshot: only the conversation comes back, and the checkout is seeded again.
 */
@Injectable()
export class AgentJobControlService {
    constructor(
        private readonly jobsRepository: AgentJobsRepository,
        private readonly jobs: AgentJobsService,
        private readonly orchestrator: OrchestratorService,
        private readonly events: AgentJobEventsService,
        private readonly checkpoints: AgentCheckpointsService,
    ) {}

    async setPriority(jobId: string, priority: number, actor: string): Promise<AgentJob> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (job.priority === priority) return job;
        const updated = await this.jobsRepository.patch(jobId, { priority });
        if (!updated) throw new BadRequestException(`Job ${jobId} could not be updated`);
        await this.events.record(jobId, 'job.priority_changed', {
            message: `Priority set to ${priority} by ${actor} (was ${job.priority})`,
            payload: { actor, from: job.priority, to: priority },
        });
        return updated;
    }

    async pause(jobId: string, reason: string | undefined, actor: string): Promise<AgentJob> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (isTerminal(job.state)) throw new BadRequestException(`Job ${jobId} is finished and cannot be paused`);
        if (job.paused) return job;

        const updated = await this.jobsRepository.patch(jobId, { paused: true, pausedAt: new Date() });
        if (!updated) throw new BadRequestException(`Job ${jobId} could not be updated`);

        const note = reason?.trim() ? ` Reason: ${reason.trim()}` : '';
        if ((WORKER_STATES as readonly string[]).includes(job.state)) {
            // The worker holds the running turn between tool calls; the container and the checkout stay exactly as they are.
            await this.orchestrator.say(
                {
                    toJobId: job.id,
                    scope: projectScope(job),
                    kind: 'hold',
                    body: `Pause requested by ${actor}. Start no new tool call until someone resumes this run.${note}`,
                },
                actor,
            );
            await this.events.record(jobId, 'job.pause_requested', {
                level: 'warn',
                message: `Pause requested by ${actor}: the worker stops between tool calls, and a worker that cannot pause carries on`,
                payload: { actor, reason: reason ?? null, state: job.state, running: true },
            });
        } else if (job.state === 'QUEUED') {
            await this.events.record(jobId, 'job.paused', {
                message: `Paused by ${actor}: the queued job will not be claimed until resumed`,
                payload: { actor, reason: reason ?? null, state: job.state, running: false },
            });
        } else {
            await this.events.record(jobId, 'job.paused', {
                message: `Paused by ${actor}: it will not be claimed again until resumed`,
                payload: { actor, reason: reason ?? null, state: job.state, running: false },
            });
        }
        return updated;
    }

    async resume(jobId: string, actor: string): Promise<AgentJob> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (!job.paused) return job;

        const updated = await this.jobsRepository.patch(jobId, { paused: false, pausedAt: null });
        if (!updated) throw new BadRequestException(`Job ${jobId} could not be updated`);

        // Only a job that was not actually running can be queued again; the others keep their worker and state.
        const running = (WORKER_STATES as readonly string[]).includes(job.state);
        const message = running
            ? `Resumed by ${actor}: the agent continues its turn where it stopped; it is not restarted or re-queued`
            : job.state === 'QUEUED'
              ? `Resumed by ${actor}: the queued job is claimable again`
              : `Resumed by ${actor}: the job keeps its current state (${job.state})`;
        await this.events.record(jobId, 'job.resumed', {
            message,
            payload: { actor, state: job.state, wasRunning: running },
        });
        return updated;
    }

    /** A coordination note for a job that can still act on it. It is read on the agent's next coordination poll. */
    async steer(jobId: string, text: string, kind: 'note' | 'question' | 'warning', actor: string): Promise<AgentJob> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (isTerminal(job.state)) throw new BadRequestException(`Finished jobs cannot be steered (state: ${job.state})`);
        const body = text.trim();
        if (!body) throw new BadRequestException('Steering needs a message for the agent');

        await this.orchestrator.say({ toJobId: job.id, scope: projectScope(job), body, kind }, actor);
        await this.events.record(job.id, 'job.steered', {
            message: `${actor} steered the job: ${body.slice(0, 200)}`,
            payload: { actor, kind, textLength: body.length },
        });
        return job;
    }

    /**
     * Retry a finished job as a new run. With a checkpoint, the new run continues that conversation instead of starting
     * from the task; the checkout is seeded again, so files the old run changed are not restored.
     */
    async retry(
        jobId: string,
        actor: string,
        options: { note?: string; autonomy?: 'interactive' | 'autonomous'; resumeFromCheckpoint?: ResumeSelection } = {},
    ): Promise<{ job: AgentJob; created: boolean }> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (!isTerminal(job.state)) throw new BadRequestException('Only finished jobs can be retried');
        // Continue the SAME job by default: the transcript, branch and checkpoints stay. A new job is `replay`, the
        // explicit feature for starting from the task again.
        const explicit = options.resumeFromCheckpoint ? (await this.checkpoints.forResume(job.id, options.resumeFromCheckpoint.checkpointId, job)).checkpoint : null;
        const latest = explicit ? null : await this.checkpoints.latest(job.id).catch(() => null);
        const checkpoint = explicit ?? (latest ? { id: latest.id, step: latest.step } : null);
        if (checkpoint) {
            await this.jobsRepository.patch(job.id, {
                policySnapshot: {
                    ...(job.policySnapshot ?? {}),
                    resumeFromCheckpoint: { jobId: job.id, checkpointId: checkpoint.id, step: checkpoint.step },
                },
            });
        }
        const note = options.note?.trim()
            ? options.note.trim().slice(0, 4000)
            : 'Retry requested. Continue from the last completed step; do not repeat work that is already done.';
        await this.jobsRepository.patch(job.id, { nextAttemptAt: null });
        const requeued = await this.jobs.requeueWithNote(job, [job.state], note, checkpoint ? `Retry requested; continues from checkpoint ${checkpoint.step}` : 'Retry requested; the same job continues');
        if (!requeued) throw new BadRequestException('The job could not be requeued');
        const resumed = await this.jobs.getJobOrThrow(job.id);
        await this.events.record(job.id, 'job.retry_requested', {
            message: checkpoint ? `Retry requested; continues from checkpoint ${checkpoint.step}` : 'Retry requested; the same job continues',
            payload: { actor, checkpoint: checkpoint?.id ?? null },
        });
        return { job: resumed, created: false };
    }

    async replay(jobId: string, actor: string, note?: string, resumeFromCheckpoint?: ResumeSelection): Promise<{ job: AgentJob; created: boolean }> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (!isTerminal(job.state)) throw new BadRequestException('Only finished jobs can be replayed');
        const replays = await this.jobsRepository.countReplays(job.id);
        if (replays >= MAX_REPLAYS_PER_JOB) {
            throw new BadRequestException(`This job was already replayed ${MAX_REPLAYS_PER_JOB} times; start a new job instead`);
        }
        const resume = resumeFromCheckpoint ? await this.checkpoints.forResume(job.id, resumeFromCheckpoint.checkpointId, job) : null;

        const feedback = note?.trim().slice(0, 4000) ?? '';
        // A replay is a new run from the SAME task and policy snapshot. Old files are not restored.
        const policySnapshot = {
            ...(job.policySnapshot ?? {}),
            replayedFromJobId: job.id,
            ...(resume ? { resumeFromCheckpoint: { jobId: job.id, checkpointId: resume.checkpoint.id, step: resume.checkpoint.step } } : {}),
        };
        const target = { ...(job.target ?? {}), replayedFromJobId: job.id };
        const { job: created, created: isNew } = await this.jobs.createJob({
            repositoryFullName: job.repositoryFullName,
            sourcePlugin: job.sourcePlugin,
            sourceScope: job.sourceScope,
            codePlugin: job.codePlugin,
            issueNumber: job.issueNumber,
            issueTitle: job.issueTitle,
            issueUrl: job.issueUrl,
            baseRef: job.baseRef,
            baseSha: job.baseSha,
            prompt: feedback && job.prompt ? `${job.prompt}\n\n${feedback}` : job.prompt,
            ownerId: job.ownerId,
            agentProvider: job.agentProvider,
            agentModel: job.agentModel,
            policySnapshot,
            target,
            targetType: job.targetType as CreateAgentJobInput['targetType'],
            role: job.role as AgentRole,
            triggerRequest: feedback && !job.prompt ? [job.triggerRequest, feedback].filter(Boolean).join('\n\n') : job.triggerRequest,
            timeoutSeconds: job.timeoutSeconds,
            priority: job.priority,
            linkedRefs: job.linkedRefs ?? [],
            mentionedHandles: job.mentionedHandles ?? [],
            trigger: 'retry',
            triggerActor: actor,
            idempotencyKey: `replay:${job.id}:${replays + 1}`,
        });
        if (isNew) {
            await this.events.record(jobId, 'job.replayed', {
                message: resume
                    ? `Replayed as ${created.id} from checkpoint ${resume.checkpoint.step}; the conversation comes back, the files do not`
                    : `Replayed from the task as ${created.id}; no filesystem state was restored`,
                payload: { actor, replayJobId: created.id, replayedFromJobId: job.id, note: Boolean(feedback), resumeFromCheckpoint: resume ? resume.checkpoint.id : null },
            });
        }
        return { job: created, created: isNew };
    }

}
