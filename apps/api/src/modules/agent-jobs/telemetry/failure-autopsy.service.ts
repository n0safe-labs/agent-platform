import { Injectable } from '@nestjs/common';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService } from '../services/agent-jobs.service';
import { buildFailureAutopsy } from './failure-autopsy';

export const AUTOPSY_EVENT_LIMIT = 200;
export const AUTOPSY_CANDIDATE_LIMIT = 80;

/** Reads the failed job, its last events and the recent failures of the same project, then classifies them. */
@Injectable()
export class FailureAutopsyService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
    ) {}

    async autopsy(jobId: string) {
        const job = await this.jobs.getJobOrThrow(jobId);
        const [events, candidates] = await Promise.all([
            this.events.history(job.id, 0, AUTOPSY_EVENT_LIMIT, true).catch(() => []),
            this.jobs.list({ repositoryFullName: job.repositoryFullName, state: 'FAILED', limit: AUTOPSY_CANDIDATE_LIMIT }).catch(() => ({ jobs: [] as AgentJob[] })),
        ]);
        const started = job.startedAt ? job.startedAt.getTime() : null;
        const finished = job.finishedAt ? job.finishedAt.getTime() : null;
        return buildFailureAutopsy(
            {
                id: job.id,
                state: job.state,
                failureKind: job.failureKind,
                failureMessage: job.failureMessage,
                repositoryFullName: job.repositoryFullName,
                role: job.role,
                agentProvider: job.agentProvider,
                agentModel: job.agentModel,
                attempts: job.attempts,
                timeoutSeconds: job.timeoutSeconds,
                durationMs: started ? (finished ?? Date.now()) - started : null,
            },
            events.map((event) => ({ type: event.type, level: event.level, message: event.message, payload: event.payload, at: event.createdAt })),
            candidates.jobs.map((candidate) => ({
                id: candidate.id,
                createdAt: candidate.createdAt.toISOString(),
                failureKind: candidate.failureKind,
                failureMessage: candidate.failureMessage,
                repositoryFullName: candidate.repositoryFullName,
                role: candidate.role,
            })),
        );
    }
}
