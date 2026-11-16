import { BadRequestException, Injectable } from '@nestjs/common';
import { CostsService } from '@/modules/costs/costs.service';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentCheckpointsService } from '../services/agent-checkpoints.service';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService, type CreateAgentJobInput } from '../services/agent-jobs.service';
import { isTerminal } from '../interfaces/agent-job-state';
import type { AgentRole } from '../utils/roles';
import { compareBranchOutcomes, type BranchOutcome } from '../telemetry/branch-compare';

export interface BranchInput {
    /** The event to branch from; omit to branch from the task itself. */
    eventSeq?: number | null;
    /** A checkpoint continues the conversation instead of the bare task. */
    checkpointId?: string | null;
    note?: string | null;
}

export const MAX_BRANCHES_PER_JOB = 5;

/**
 * A branch is a new run of the same task, with the chosen event or checkpoint recorded in its lineage. It never restores
 * files: the checkout is seeded again, so a branch compares decisions, not snapshots.
 */
@Injectable()
export class JobBranchingService {
    constructor(
        private readonly repository: AgentJobsRepository,
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
        private readonly checkpoints: AgentCheckpointsService,
        private readonly costs: CostsService,
    ) {}

    async branch(jobId: string, actor: string, input: BranchInput = {}) {
        const job = await this.jobs.getJobOrThrow(jobId);
        if (!isTerminal(job.state)) throw new BadRequestException('Only a finished job can be branched');
        const { jobs: sameRepository } = await this.repository.list({ repositoryFullName: job.repositoryFullName, limit: 500 });
        const branchCount = sameRepository.filter((candidate) => ((candidate.policySnapshot ?? {}) as Record<string, unknown>).branchedFromJobId === job.id).length;
        if (branchCount >= MAX_BRANCHES_PER_JOB) throw new BadRequestException(`This job was already branched ${MAX_BRANCHES_PER_JOB} times; start a new job instead`);

        let eventSeq: number | null = null;
        if (input.eventSeq !== undefined && input.eventSeq !== null) {
            if (!Number.isInteger(input.eventSeq) || input.eventSeq < 1) throw new BadRequestException('eventSeq must be a positive integer');
            const [event] = await this.events.history(job.id, input.eventSeq - 1, 1);
            if (!event || event.seq !== input.eventSeq) throw new BadRequestException(`Event ${input.eventSeq} does not belong to job ${job.id}`);
            eventSeq = event.seq;
        }
        const resume = input.checkpointId ? await this.checkpoints.forResume(job.id, input.checkpointId, job) : null;
        if (!eventSeq && !resume) {
            // Branching from the task is the ordinary replay; make the intent explicit instead of silently duplicating it.
            const [first] = await this.events.history(job.id, 0, 1);
            eventSeq = first?.seq ?? null;
        }

        const feedback = input.note?.trim().slice(0, 4000) ?? '';
        const lineage = { jobId: job.id, eventSeq, checkpointId: resume?.checkpoint.id ?? null, step: resume?.checkpoint.step ?? null };
        const policySnapshot = {
            ...(job.policySnapshot ?? {}),
            branchedFromJobId: job.id,
            branchedFrom: lineage,
            ...(resume ? { resumeFromCheckpoint: { jobId: job.id, checkpointId: resume.checkpoint.id, step: resume.checkpoint.step } } : {}),
        };
        const target = { ...(job.target ?? {}), branchedFromJobId: job.id };
        const created = await this.jobs.createJob({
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
            idempotencyKey: `branch:${job.id}:${eventSeq ?? 'task'}:${resume?.checkpoint.id ?? 'task'}`,
        });
        if (created.created) {
            await this.events.record(job.id, 'job.branched', {
                message: resume
                    ? `Branched as ${created.job.id} from checkpoint ${resume.checkpoint.step} (event ${eventSeq})`
                    : `Branched as ${created.job.id} from event ${eventSeq}; the checkout starts again`,
                payload: { actor, branchJobId: created.job.id, eventSeq, checkpointId: resume?.checkpoint.id ?? null, note: Boolean(feedback) },
            });
            await this.events.record(created.job.id, 'job.branched_from', {
                message: `Continues the decision at event ${eventSeq} of ${job.id}`,
                payload: { jobId: created.job.id, fromJobId: job.id, eventSeq, checkpointId: resume?.checkpoint.id ?? null, step: resume?.checkpoint.step ?? null },
            });
        }
        return created;
    }

    /** The source run plus every branch/replay it started, each compared with the source outcome. */
    async lineage(jobId: string) {
        const source = await this.jobs.getJobOrThrow(jobId);
        const { jobs } = await this.repository.list({ repositoryFullName: source.repositoryFullName, limit: 500 });
        const branches = jobs
            .filter((job) => {
                const snapshot = (job.policySnapshot ?? {}) as Record<string, unknown>;
                return snapshot.branchedFromJobId === source.id || snapshot.replayedFromJobId === source.id;
            })
            .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
            .slice(0, 10);
        const base = await this.outcome(source);
        const entries = await Promise.all(
            branches.map(async (branch) => {
                const outcome = await this.outcome(branch);
                return { ...outcome, comparison: compareBranchOutcomes(base, outcome) };
            }),
        );
        return { source: base, branches: entries };
    }

    private async outcome(job: AgentJob): Promise<BranchOutcome> {
        const cost = await this.costs.forJob(job.id).catch(() => null);
        const started = job.startedAt?.getTime() ?? null;
        return {
            jobId: job.id,
            state: job.state,
            createdAt: job.createdAt.toISOString(),
            finishedAt: job.finishedAt?.toISOString() ?? null,
            durationMs: started === null ? null : (job.finishedAt?.getTime() ?? Date.now()) - started,
            costUsd: cost?.costUsd ?? null,
            failureKind: job.failureKind,
            resultSummary: job.resultSummary,
            branchName: job.branchName,
        };
    }
}
