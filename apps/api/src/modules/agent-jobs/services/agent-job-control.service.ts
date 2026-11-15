import { BadRequestException, Injectable } from '@nestjs/common';
import { AgentJobEventsService } from './agent-job-events.service';
import { AgentJobsService, type CreateAgentJobInput } from './agent-jobs.service';
import { OrchestratorService } from './orchestrator.service';
import { projectScope } from './shared-memory.service';
import { AgentJobsRepository, type AgentJob } from '../repositories/agent-jobs.repository';
import { WORKER_STATES, isTerminal } from '../interfaces/agent-job-state';
import type { AgentRole } from '../utils/roles';

/** A task can only be replayed this many times; a replay is a new run, not an infinite loop. */
export const MAX_REPLAYS_PER_JOB = 5;

/**
 * Person-driven control of a job: priority, pause/resume, steering and replay. Nothing here pretends a running agent
 * stopped: a pause on a live job is a coordination note, and a replay starts from the task, never from old files.
 */
@Injectable()
export class AgentJobControlService {
    constructor(
        private readonly jobsRepository: AgentJobsRepository,
        private readonly jobs: AgentJobsService,
        private readonly orchestrator: OrchestratorService,
        private readonly events: AgentJobEventsService,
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
            // A live worker is NOT frozen or stopped: tell the agent, record that this is only a request.
            await this.orchestrator.say(
                {
                    toJobId: job.id,
                    scope: projectScope(job),
                    kind: 'hold',
                    body: `Pause requested by ${actor}. Finish the current step and stop safely; the files are not frozen and the process was not killed.${note}`,
                },
                actor,
            );
            await this.events.record(jobId, 'job.pause_requested', {
                level: 'warn',
                message: `Pause requested by ${actor}: the agent was notified and has not been stopped`,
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
            ? `Resumed by ${actor}: the running agent continues, it is not restarted or re-queued`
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

    async replay(jobId: string, actor: string, note?: string): Promise<{ job: AgentJob; created: boolean }> {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (!isTerminal(job.state)) throw new BadRequestException('Only finished jobs can be replayed');
        const replays = await this.jobsRepository.countReplays(job.id);
        if (replays >= MAX_REPLAYS_PER_JOB) {
            throw new BadRequestException(`This job was already replayed ${MAX_REPLAYS_PER_JOB} times; start a new job instead`);
        }

        const feedback = note?.trim().slice(0, 4000) ?? '';
        // A replay is a new run from the SAME task and policy snapshot. Old files are not restored.
        const policySnapshot = { ...(job.policySnapshot ?? {}), replayedFromJobId: job.id };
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
                message: `Replayed from the task as ${created.id}; no filesystem state was restored`,
                payload: { actor, replayJobId: created.id, replayedFromJobId: job.id, note: Boolean(feedback) },
            });
        }
        return { job: created, created: isNew };
    }
}
