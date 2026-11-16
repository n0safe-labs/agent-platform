import { Injectable } from '@nestjs/common';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService } from '../services/agent-jobs.service';
import { buildCrossAgentTrace, type TraceEvent, type TraceRun } from './cross-agent-waterfall';

/** A runaway spawn tree must not turn one page read into an unbounded walk. */
export const MAX_TRACE_JOBS = 25;
const MAX_EVENTS = 300;

/** Builds the parent + sub-agent trace for the job page from the jobs and events already stored. */
@Injectable()
export class CrossAgentTraceService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
    ) {}

    /** Ancestors first so the root has a stable start, then every descendant breadth-first. */
    private async runsFor(root: AgentJob): Promise<AgentJob[]> {
        const runs: AgentJob[] = [];
        const seen = new Set<string>();
        const add = (job: AgentJob): boolean => {
            if (seen.has(job.id) || runs.length >= MAX_TRACE_JOBS) return false;
            seen.add(job.id);
            runs.push(job);
            return true;
        };

        const ancestors: AgentJob[] = [];
        let parentId = root.parentJobId;
        while (parentId && ancestors.length < 10) {
            const parent = await this.jobs.getJobOrThrow(parentId).catch(() => null);
            if (!parent || seen.has(parent.id)) break;
            seen.add(parent.id);
            ancestors.unshift(parent);
            parentId = parent.parentJobId;
        }
        for (const ancestor of ancestors) runs.push(ancestor);
        add(root);

        const queue = [root.id];
        while (queue.length && runs.length < MAX_TRACE_JOBS) {
            const id = queue.shift()!;
            const children = await this.jobs.listChildren(id).catch(() => [] as AgentJob[]);
            for (const child of children) {
                if (!add(child)) continue;
                queue.push(child.id);
            }
        }
        return runs;
    }

    private async eventsFor(jobId: string): Promise<TraceEvent[]> {
        const events = await this.events.history(jobId, 0, MAX_EVENTS, true).catch(() => []);
        return events.map((event) => ({
            seq: event.seq,
            type: event.type,
            at: event.createdAt,
            label:
                typeof event.payload?.toolName === 'string'
                    ? event.payload.toolName
                    : typeof event.payload?.name === 'string'
                      ? event.payload.name
                      : undefined,
            payload: event.payload,
        }));
    }

    private toRun(job: AgentJob, events: TraceEvent[]): TraceRun {
        return {
            jobId: job.id,
            parentJobId: job.parentJobId,
            label: job.issueTitle?.trim() || `${job.sourceScope || job.repositoryFullName}#${job.issueNumber}`,
            role: job.role,
            state: job.state,
            startTime: (job.startedAt ?? job.createdAt).toISOString(),
            ...(job.finishedAt ? { endTime: job.finishedAt.toISOString() } : {}),
            events,
        };
    }

    async trace(jobId: string) {
        const root = await this.jobs.getJobOrThrow(jobId);
        const jobs = await this.runsFor(root);
        const runs = await Promise.all(jobs.map(async (job) => this.toRun(job, await this.eventsFor(job.id))));
        return buildCrossAgentTrace(runs);
    }
}
