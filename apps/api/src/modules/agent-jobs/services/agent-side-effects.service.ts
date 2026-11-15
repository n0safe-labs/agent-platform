import { Injectable, Logger } from '@nestjs/common';
import { MAX_COMMENTS_PER_JOB, MAX_ENVIRONMENTS_PER_JOB, MAX_ENVIRONMENT_REQUESTS_PER_JOB, MAX_MESSAGES_PER_JOB, type AgentComment, type AgentMessage, type EnvironmentNote, type EnvironmentRequestNote, type MemoryNote, type ParentMessage, type WorkClaim } from '@agent-platform/api-contracts';
import type { AgentJob } from '@/config/drizzle/schema';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentCoordinationRepository } from '../repositories/agent-coordination.repository';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentJobEventsService } from './agent-job-events.service';
import { EnvironmentsService } from './environments.service';
import { UsageService } from '@/modules/extensions/usage.service';
import { FollowUpService } from './follow-up.service';
import { SharedMemoryService, projectScope } from './shared-memory.service';

/**
 * What an agent asks the platform to do on its behalf while it works. The agent holds no credentials: it emits a small
 * message, the session service validates its shape, and this service decides whether to act (caps per run, the project's
 * follow-up level, messages only to jobs of the same project) and records what happened. It never throws into the run.
 */
@Injectable()
export class AgentSideEffectsService {
    private readonly logger = new Logger(AgentSideEffectsService.name);
    private readonly comments = new Map<string, Set<string>>();
    private readonly environmentCounts = new Map<string, { notes: number; requests: number }>();

    constructor(
        private readonly followUp: FollowUpService,
        private readonly memory: SharedMemoryService,
        private readonly coordination: AgentCoordinationRepository,
        private readonly jobs: AgentJobsRepository,
        private readonly events: AgentJobEventsService,
        private readonly environments: EnvironmentsService,
        private readonly usage: UsageService,
    ) {}

    /** Dispatches one `agent.<type>` event the worker just recorded. Unknown types are ignored. */
    async handle(job: AgentJob, type: string, payload: Record<string, unknown> | undefined): Promise<void> {
        try {
            // Which agent features are really used: the ledger behind the dashboard's usage table.
            void this.usage.record(({ comment: 'post_comment', remember: 'remember', claim: 'declare_work', message: 'message_agents', environment: 'register_environment', environment_request: 'request_environment' } as Record<string, string>)[type] ?? `agent_${type}`, job);
            if (type === 'comment') await this.comment(job, payload?.comment as AgentComment);
            else if (type === 'remember') await this.remember(job, payload?.note as MemoryNote);
            else if (type === 'claim') await this.claim(job, payload?.claim as WorkClaim);
            else if (type === 'message') await this.message(job, payload?.message as AgentMessage);
            else if (type === 'parent_message') await this.parentMessage(job, payload?.message as ParentMessage);
            else if (type === 'environment') await this.environment(job, payload?.environment as EnvironmentNote);
            else if (type === 'environment_request') await this.environmentRequest(job, payload?.request as EnvironmentRequestNote);
        } catch (error) {
            this.logger.warn(`Side effect "${type}" of job ${job.id} failed: ${sanitizeError(error)}`);
        }
    }

    /** The job ended (any way): its claims stop counting and its comment budget is forgotten. */
    async finished(job: Pick<AgentJob, 'id'>): Promise<void> {
        this.comments.delete(job.id);
        this.environmentCounts.delete(job.id);
        await this.coordination.releaseForJob(job.id).catch(() => undefined);
    }

    private async comment(job: AgentJob, comment: AgentComment | undefined): Promise<void> {
        if (!comment) return;
        const keys = this.comments.get(job.id) ?? new Set<string>();
        // The same key edits in place, so only a NEW key counts against the cap.
        if (!keys.has(comment.key) && keys.size >= MAX_COMMENTS_PER_JOB) {
            await this.events.record(job.id, 'agent.comment_refused', { level: 'warn', message: `Comment "${comment.key}" not posted: at most ${MAX_COMMENTS_PER_JOB} comments per run` });
            return;
        }
        const posted = await this.followUp.agentComment(job, comment);
        if (!posted) {
            await this.events.record(job.id, 'agent.comment_refused', { level: 'warn', message: `Comment "${comment.key}" not posted (follow-ups are off for this project, or the platform refused it)` });
            return;
        }
        keys.add(comment.key);
        this.comments.set(job.id, keys);
        await this.events.record(job.id, 'agent.comment_posted', { message: `Posted a ${comment.kind} comment${comment.title ? `: ${comment.title}` : ''}`, payload: { key: comment.key, kind: comment.kind } });
    }

    private async remember(job: AgentJob, note: MemoryNote | undefined): Promise<void> {
        if (!note) return;
        const result = await this.memory.remember(job, note);
        await this.events.record(job.id, result.stored ? 'agent.memory_saved' : 'agent.memory_refused', {
            level: result.stored ? 'info' : 'warn',
            message: result.stored ? `${result.merged ? 'Updated' : 'Saved'} a ${note.kind} for later runs: ${note.title}` : `Memory not saved: ${result.reason}`,
            payload: { id: result.id ?? null, scope: note.scope },
        });
    }

    private async claim(job: AgentJob, claim: WorkClaim | undefined): Promise<void> {
        if (!claim) return;
        await this.coordination.upsertClaim({ jobId: job.id, codePlugin: job.codePlugin, repository: job.repositoryFullName, paths: claim.paths, intent: claim.intent });
        await this.events.record(job.id, 'agent.claim_recorded', { message: `Will change ${claim.paths.slice(0, 5).join(', ')}${claim.paths.length > 5 ? ` and ${claim.paths.length - 5} more` : ''}`, payload: { paths: claim.paths } });
    }

    private async message(job: AgentJob, message: AgentMessage | undefined): Promise<void> {
        if (!message) return;
        if ((await this.coordination.countMessagesFrom(job.id)) >= MAX_MESSAGES_PER_JOB) {
            await this.events.record(job.id, 'agent.message_refused', { level: 'warn', message: `Message not sent: at most ${MAX_MESSAGES_PER_JOB} per run` });
            return;
        }
        // An agent can only speak to its own project; a job id elsewhere is dropped, never delivered.
        if (message.to !== 'all') {
            const target = await this.jobs.findById(message.to).catch(() => null);
            if (!target || projectScope(target) !== projectScope(job)) {
                await this.events.record(job.id, 'agent.message_refused', { level: 'warn', message: 'Message not sent: that job is not in this project' });
                return;
            }
        }
        await this.coordination.createMessage({ fromJobId: job.id, toJobId: message.to === 'all' ? null : message.to, scope: projectScope(job), kind: message.kind, body: message.body, source: 'agent' });
        await this.events.record(job.id, 'agent.message_sent', { message: `Told ${message.to === 'all' ? 'the other agents in this project' : 'another agent'}: ${message.body.slice(0, 120)}`, payload: { to: message.to } });
        // The recipient's own session sees the message arrive, without waiting for its next restart.
        if (message.to !== 'all') {
            await this.events.record(message.to, 'agent.message_received', {
                level: message.kind === 'warning' ? 'warn' : 'info',
                message: `${message.kind === 'question' ? 'A question' : message.kind === 'warning' ? 'A warning' : 'A note'} from another agent: ${message.body.slice(0, 500)}`,
                payload: { fromJobId: job.id, kind: message.kind, body: message.body, href: `/jobs/${job.id}` },
            });
        }
    }

    /** A sub-agent's note for its parent: stored as coordination, and shown live on the parent's session. */
    private async parentMessage(job: AgentJob, message: ParentMessage | undefined): Promise<void> {
        if (!message) return;
        if (!job.parentJobId) {
            await this.events.record(job.id, 'agent.parent_message_refused', { level: 'warn', message: 'Not sent: this job has no parent job' });
            return;
        }
        if ((await this.coordination.countMessagesFrom(job.id)) >= MAX_MESSAGES_PER_JOB) {
            await this.events.record(job.id, 'agent.parent_message_refused', { level: 'warn', message: `Not sent to the parent: at most ${MAX_MESSAGES_PER_JOB} messages per run` });
            return;
        }
        await this.coordination.createMessage({ fromJobId: job.id, toJobId: job.parentJobId, scope: projectScope(job), kind: message.kind, body: message.body, source: 'agent' });
        await this.events.record(job.id, 'agent.parent_message_sent', { message: `Told the parent job: ${message.body.slice(0, 120)}`, payload: { parentJobId: job.parentJobId } });
        await this.events.record(job.parentJobId, 'agent.message_received', {
            level: message.kind === 'warning' ? 'warn' : 'info',
            message: `${message.kind === 'question' ? 'A question' : message.kind === 'warning' ? 'A warning' : 'A note'} from sub-agent “${job.issueTitle ?? `#${job.issueNumber}`}”: ${message.body.slice(0, 500)}`,
            payload: { fromJobId: job.id, kind: message.kind, body: message.body, href: `/jobs/${job.id}` },
        });
    }

    private counts(job: AgentJob) {
        const counts = this.environmentCounts.get(job.id) ?? { notes: 0, requests: 0 };
        this.environmentCounts.set(job.id, counts);
        return counts;
    }

    private async environment(job: AgentJob, note: EnvironmentNote | undefined): Promise<void> {
        if (!note) return;
        const counts = this.counts(job);
        if (counts.notes >= MAX_ENVIRONMENTS_PER_JOB) {
            await this.events.record(job.id, 'agent.environment_refused', { level: 'warn', message: `Environment "${note.name}" not recorded: at most ${MAX_ENVIRONMENTS_PER_JOB} per run` });
            return;
        }
        counts.notes += 1;
        const result = await this.environments.recordFromAgent(job, note);
        await this.events.record(job.id, result.stored ? 'agent.environment_recorded' : 'agent.environment_refused', {
            level: result.stored ? 'info' : 'warn',
            message: result.stored ? `${result.updated ? 'Updated' : 'Noted'} the ${note.kind} environment “${note.name}” (${note.baseUrl}); a person still has to confirm it` : `Environment “${note.name}” not recorded: ${result.reason}`,
            payload: { name: note.name, kind: note.kind, baseUrl: note.baseUrl },
        });
    }

    private async environmentRequest(job: AgentJob, note: EnvironmentRequestNote | undefined): Promise<void> {
        if (!note) return;
        const counts = this.counts(job);
        if (counts.requests >= MAX_ENVIRONMENT_REQUESTS_PER_JOB) {
            await this.events.record(job.id, 'agent.environment_refused', { level: 'warn', message: `Environment request not recorded: at most ${MAX_ENVIRONMENT_REQUESTS_PER_JOB} per run` });
            return;
        }
        counts.requests += 1;
        await this.environments.requestFromAgent(job, note);
        await this.events.record(job.id, 'agent.environment_requested', { message: `Asked the team for an environment: ${note.need}`, payload: { need: note.need, reason: note.reason } });
    }
}
