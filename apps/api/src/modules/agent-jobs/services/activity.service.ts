import { Injectable } from '@nestjs/common';
import type { AgentJob } from '@/config/drizzle/schema';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentCoordinationRepository } from '../repositories/agent-coordination.repository';
import { AgentJobEventsService } from './agent-job-events.service';
import { WorkGateways } from './repository-gateway';
import { touchedPaths } from '../utils/touched-paths';
import { projectScope } from './shared-memory.service';
import type { ActiveJob } from '../utils/orchestration';
import type { MessageLine, OtherWork } from '../utils/shared-context';
import type { AgentJobState } from '../interfaces/agent-job-state';

/** Every state in which a job is, or is about to be, doing something: what the orchestrator watches. */
export const WATCHED_STATES: readonly AgentJobState[] = ['QUEUED', 'SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING'];
const EVENT_WINDOW = 400;

/**
 * What is going on across all jobs right now, in the shapes the other parts need: a snapshot for the orchestrator and
 * "who else is working" for an agent's instructions. Files touched come from the recorded tool calls (what was done);
 * files claimed come from the agent's own declaration (what it means to do).
 */
@Injectable()
export class ActivityService {
    constructor(
        private readonly jobs: AgentJobsRepository,
        private readonly coordination: AgentCoordinationRepository,
        private readonly events: AgentJobEventsService,
        private readonly work: WorkGateways,
    ) {}

    private refOf(job: AgentJob): string {
        try {
            return this.work.for(job.sourcePlugin).formatRef(job.sourceScope ?? job.repositoryFullName, job.issueNumber);
        } catch {
            return `${job.repositoryFullName}#${job.issueNumber}`;
        }
    }

    /** Main-checkout files a job has changed so far (other repositories it writes to are not compared). */
    private async touchedBy(job: AgentJob): Promise<string[]> {
        if (job.state === 'QUEUED') return [];
        const history = await this.events.history(job.id, 0, EVENT_WINDOW, true).catch(() => []);
        return [...new Set(touchedPaths(history).filter((entry) => entry.repository === null).map((entry) => entry.path))];
    }

    async snapshot(): Promise<ActiveJob[]> {
        const rows = await this.jobs.listInStates(WATCHED_STATES, 300);
        const claims = await this.coordination.claimsForJobs(rows.map((row) => row.id));
        const out: ActiveJob[] = [];
        for (const job of rows) {
            const mine = claims.filter((claim) => claim.jobId === job.id && claim.codePlugin === job.codePlugin && claim.repository.toLowerCase() === job.repositoryFullName.toLowerCase());
            out.push({
                id: job.id,
                state: job.state,
                codePlugin: job.codePlugin,
                repository: job.repositoryFullName,
                project: projectScope(job),
                ref: this.refOf(job),
                title: job.issueTitle ?? '',
                text: [job.issueTitle, job.triggerRequest].filter(Boolean).join('\n'),
                parentJobId: job.parentJobId,
                createdAt: job.createdAt.getTime(),
                startedAt: job.startedAt ? job.startedAt.getTime() : null,
                touched: await this.touchedBy(job),
                claimed: mine.flatMap((claim) => claim.paths),
                // The orchestrator stops a job once; the run it queued again carries its name.
                interventions: job.trigger === 'retry' && job.triggerActor === 'orchestrator' ? 1 : 0,
            });
        }
        return out;
    }

    /** What other agents are doing, for this job's instructions: same project or same repository, newest first. */
    async othersFor(job: AgentJob, limit = 6): Promise<OtherWork[]> {
        const rows = (await this.jobs.listInStates(WATCHED_STATES.filter((state) => state !== 'QUEUED'), 100)).filter((row) => row.id !== job.id && row.parentJobId !== job.id && job.parentJobId !== row.id);
        const mine = projectScope(job);
        const relevant = rows.filter((row) => projectScope(row) === mine || (row.codePlugin === job.codePlugin && row.repositoryFullName === job.repositoryFullName));
        const claims = await this.coordination.claimsForJobs(relevant.map((row) => row.id));
        const out: OtherWork[] = [];
        for (const row of relevant.slice(-limit)) {
            const claim = claims.find((entry) => entry.jobId === row.id);
            const touched = await this.touchedBy(row);
            out.push({
                jobId: row.id,
                ref: this.refOf(row),
                title: row.issueTitle ?? '',
                state: row.state,
                paths: [...new Set([...touched, ...(claim?.paths ?? [])])],
                ...(claim?.intent ? { intent: claim.intent } : {}),
                minutes: row.startedAt ? Math.max(0, Math.round((Date.now() - row.startedAt.getTime()) / 60_000)) : null,
                sameRepository: row.codePlugin === job.codePlugin && row.repositoryFullName === job.repositoryFullName,
            });
        }
        return out;
    }

    /** What was said to this job (by the orchestrator, a person or another agent) since `since`. */
    async messagesFor(job: AgentJob, since: Date): Promise<MessageLine[]> {
        const rows = await this.coordination.messagesFor(job.id, projectScope(job), since, 10);
        const refs = new Map<string, string>();
        const out: MessageLine[] = [];
        for (const row of rows.reverse()) {
            let from = row.source === 'agent' ? 'another agent' : row.source;
            if (row.fromJobId) {
                if (!refs.has(row.fromJobId)) {
                    const sender = await this.jobs.findById(row.fromJobId).catch(() => null);
                    refs.set(row.fromJobId, sender ? this.refOf(sender) : 'another agent');
                }
                from = refs.get(row.fromJobId) ?? from;
            }
            out.push({ from, kind: row.kind, body: row.body });
        }
        return out;
    }
}
