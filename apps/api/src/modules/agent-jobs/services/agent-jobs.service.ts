import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { parseQuestionForm, renderAnswers, validateAnswers } from '@agent-platform/api-contracts';
import { AgentJobsRepository, type AgentJob, type AgentJobListParams, type SchedulingCounts } from '../repositories/agent-jobs.repository';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { AgentJobEventsService } from './agent-job-events.service';
import { AGENT_JOB_STATES, canTransition, isTerminal, type AgentJobState } from '../interfaces/agent-job-state';
import { canAdmit, orderClaimable, quotaLimitsFrom, quotaRequestFor, type QuotaEnvironment } from '../scheduling/scheduler-policy';
import { assertInScope } from '../utils/scope';
import type { AgentRole } from '../utils/roles';
import { isAgentRole } from '../utils/roles';
import type { NewAgentJob } from '@/config/drizzle/schema';
import { applySnapshot } from '../policy/policy';
import { FollowUpService } from './follow-up.service';
import { PolicyService } from '../policy/policy.service';

export type AgentJobTriggerName =
    | 'issue_label'
    | 'assigned'
    | 'issue_opened'
    | 'issue_comment'
    | 'manual'
    | 'retry'
    | 'mention'
    | 'pull_request'
    | 'sub_agent'
    | 'ci_fix';
export interface LinkedRef {
    repositoryFullName: string;
    number: number;
    type: 'issue' | 'pull_request';
}

export interface CreateAgentJobInput {
    /** The CODE repository: where the checkout, the branch and the pull request are. */
    repositoryFullName: string;
    /** Platform plugin the request came from (and where the bot answers). */
    sourcePlugin: string;
    /** The repository or project on that platform; defaults to `repositoryFullName` (a repository that is its own code). */
    sourceScope?: string | null;
    /** Platform plugin that hosts the code. */
    codePlugin: string;
    /** The item's number on its source platform (the numeric part of `PROJ-123`). */
    issueNumber: number;
    issueTitle?: string | null;
    issueUrl?: string | null;
    baseRef?: string | null;
    baseSha?: string | null;
    prompt?: string | null;
    ownerId?: string | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    /** Comment that carried the trigger (acknowledged on the host). */
    triggerCommentId?: number | null;
    /** The mention text the person wrote (authorized actors only). */
    triggerRequest?: string | null;
    /** The effective policy that allowed this job; it keeps governing the run. */
    policySnapshot?: Record<string, unknown> | null;
    /** Eval suite/case an eval job belongs to. */
    evalContext?: Record<string, unknown> | null;
    timeoutSeconds?: number | null;
    trigger: AgentJobTriggerName;
    triggerActor?: string | null;
    role?: AgentRole | null;
    targetType?: 'issue' | 'pull_request' | 'release' | 'commits' | 'repository' | 'diff' | 'text' | 'task';
    /** What a review or test run is about when it is not one ticket or pull request (see utils/review-target). */
    target?: Record<string, unknown> | null;
    parentJobId?: string | null;
    /** Assistant conversation that asked for the work, when one did. */
    originConversationId?: string | null;
    linkedRefs?: LinkedRef[];
    mentionedHandles?: string[];
    /** Higher is claimed first; ties run oldest first. */
    priority?: number;
    idempotencyKey?: string | null;
}

export interface SpawnSubAgentInput {
    parentJobId: string;
    /** The work scope the follow-up item lives in (on `sourcePlugin`, by default the parent's platform). */
    repositoryFullName: string;
    /** The platform the follow-up item lives on; set when it is not the parent's own (a linked platform). */
    sourcePlugin?: string;
    /** The scope was checked against a platform link by the caller, so the parent project's own scope list does not apply. */
    viaLink?: boolean;
    issueNumber: number;
    targetType?: 'issue' | 'pull_request';
    role?: AgentRole;
    prompt?: string;
    title?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Server queue view (pure): position in the claim order, why a job cannot start yet, and a wait estimate.
// ---------------------------------------------------------------------------------------------------------------

export type ServerQueueBlockerCode = 'paused' | 'retry-scheduled' | 'attempts-exhausted' | 'admission' | 'quota';

export interface ServerQueueBlocker {
    code: ServerQueueBlockerCode;
    label: string;
}

export interface ServerQueueEntry {
    jobId: string;
    /** 1-based place in the claim order: an estimate, because the queue changes between reads. */
    position: number;
    blockers: ServerQueueBlocker[];
    nextAttemptAt: string | null;
    estimatedWaitMs: number | null;
    estimatedStartAt: string | null;
}

export interface ServerQueueView {
    entries: ServerQueueEntry[];
    observedMedianDurationMs: number | null;
    activeCount: number;
    queuedCount: number;
    freeSlots: number;
    generatedAt: string;
}

export interface QueueViewJob {
    id: string;
    priority?: number;
    createdAt?: Date | number;
    sourcePlugin?: string | null;
    sourceScope?: string | null;
    repositoryFullName: string;
    paused?: boolean | null;
    attempts: number;
    maxAttempts: number;
    nextAttemptAt?: Date | string | null;
    triggerActor?: string | null;
    agentModel?: string | null;
}

export interface QueueViewInput {
    jobs: readonly QueueViewJob[];
    counts: SchedulingCounts;
    globalMax: number;
    now: number;
    medianDurationMs: number | null;
    /** Quota env (the scheduler reads the same process env). */
    environment?: QuotaEnvironment;
    /** The project's own concurrency and default model, keyed the same way the scheduler finds them. */
    configFor?: (job: QueueViewJob) => { maxConcurrentJobs?: number | null; agentModel?: string | null } | null;
}

const timeOf = (value: Date | number | string | null | undefined): number | null => {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
};

/** Median duration of the runs a caller handed in, or null when none has a usable start and finish. */
export function medianRunDurationMs(jobs: ReadonlyArray<{ startedAt?: Date | string | null; finishedAt?: Date | string | null }>): number | null {
    const durations = jobs
        .flatMap((job) => {
            const start = timeOf(job.startedAt);
            const end = timeOf(job.finishedAt);
            return start !== null && end !== null && end > start ? [end - start] : [];
        })
        .sort((a, b) => a - b);
    if (!durations.length) return null;
    const middle = Math.floor(durations.length / 2);
    return durations.length % 2 ? durations[middle]! : Math.round((durations[middle - 1]! + durations[middle]!) / 2);
}

/** Coarse wait: the place divided by the slots the queue drains through, times the observed run duration. */
export function estimatedWaitMs(position: number, freeSlots: number, medianDurationMs: number | null): number | null {
    if (medianDurationMs === null || medianDurationMs <= 0) return null;
    const slots = Math.max(1, Math.trunc(freeSlots));
    return Math.ceil(Math.max(1, Math.trunc(position)) / slots) * medianDurationMs;
}

/**
 * The queue as the server sees it. Claim order is the scheduler's own (`orderClaimable`), blockers are the same
 * refusals admission makes, and the wait is an estimate from observed run durations, never a promise.
 */
export function buildServerQueue(input: QueueViewInput): ServerQueueView {
    const { jobs, counts, now } = input;
    const environment = input.environment ?? {};
    const freeSlots = Math.max(1, Math.trunc(input.globalMax) - counts.active);
    const entries = orderClaimable<QueueViewJob>(jobs).map((job, index) => {
        const position = index + 1;
        const config = input.configFor?.(job) ?? null;
        const next = timeOf(job.nextAttemptAt);
        const blockers: ServerQueueBlocker[] = [];
        if (job.paused === true) blockers.push({ code: 'paused', label: 'On hold by a person' });
        if (next !== null && next > now) blockers.push({ code: 'retry-scheduled', label: 'Waiting for its next attempt' });
        if (job.maxAttempts > 0 && job.attempts >= job.maxAttempts) blockers.push({ code: 'attempts-exhausted', label: `Used all ${job.maxAttempts} attempts` });
        const decision = canAdmit(quotaLimitsFrom(environment, config?.maxConcurrentJobs ?? 1), quotaRequestFor(job, config?.agentModel), counts);
        if (!decision.admit) {
            blockers.push({ code: decision.reason === 'queue-full' ? 'admission' : 'quota', label: decision.detail });
        }
        const blocked = blockers.some((blocker) => blocker.code === 'paused' || blocker.code === 'attempts-exhausted');
        const wait = blocked ? null : estimatedWaitMs(position, freeSlots, input.medianDurationMs);
        const retryReadyAt = next !== null && next > now ? next : null;
        const startAt = wait !== null ? Math.max(now + wait, retryReadyAt ?? 0) : retryReadyAt;
        return {
            jobId: job.id,
            position,
            blockers,
            nextAttemptAt: next === null ? null : new Date(next).toISOString(),
            estimatedWaitMs: wait,
            estimatedStartAt: startAt === null ? null : new Date(startAt).toISOString(),
        };
    });
    return {
        entries,
        observedMedianDurationMs: input.medianDurationMs,
        activeCount: counts.active,
        queuedCount: counts.queued,
        freeSlots,
        generatedAt: new Date(now).toISOString(),
    };
}

@Injectable()
export class AgentJobsService {
    constructor(
        private readonly jobsRepository: AgentJobsRepository,
        private readonly configsRepository: AgentRepositoryConfigsRepository,
        private readonly events: AgentJobEventsService,
        private readonly followUp: FollowUpService,
        private readonly policies: PolicyService,
    ) {}

    /**
     * Create a durable job. The idempotency key makes repeated webhook deliveries
     * and retried manual requests collapse into exactly one job.
     */
    async createJob(input: CreateAgentJobInput): Promise<{ job: AgentJob; created: boolean }> {
        const sourceScope = input.sourceScope ?? input.repositoryFullName;
        const config = await this.configsRepository.findByScope(input.sourcePlugin, sourceScope);
        const targetType = input.targetType ?? 'issue';
        const role: AgentRole = input.role ?? (targetType === 'pull_request' ? 'code_reviewer' : 'issue_solver');

        const idempotencyKey =
            input.idempotencyKey && input.idempotencyKey.trim().length > 0
                ? input.idempotencyKey
                : this.deriveIdempotencyKey(input);

        const values: NewAgentJob = {
            idempotencyKey,
            trigger: input.trigger,
            triggerActor: input.triggerActor ?? null,
            sourcePlugin: input.sourcePlugin,
            sourceScope,
            codePlugin: input.codePlugin,
            repositoryFullName: input.repositoryFullName,
            issueNumber: input.issueNumber,
            issueTitle: input.issueTitle ?? null,
            issueUrl: input.issueUrl ?? null,
            // A scope bound to a DIFFERENT repository must not inherit its own policy's branch name: the checkout falls back to that repository's default branch.
            baseRef: input.baseRef ?? (sourceScope === input.repositoryFullName && input.sourcePlugin === input.codePlugin ? config?.baseBranch : null) ?? null,
            baseSha: input.baseSha ?? null,
            prompt: input.prompt ?? null,
            ownerId: input.ownerId ?? null,
            agentProvider: input.agentProvider ?? config?.agentProvider ?? 'copilotcli',
            agentModel: input.agentModel ?? config?.agentModel ?? null,
            triggerCommentId: input.triggerCommentId ?? null,
            triggerRequest: input.triggerRequest ?? null,
            policySnapshot: input.policySnapshot ?? null,
            evalContext: input.evalContext ?? null,
            timeoutSeconds: input.timeoutSeconds ?? config?.jobTimeoutSeconds ?? 900,
            priority: input.priority ?? 0,
            maxAttempts: 3,
            state: 'QUEUED',
            role,
            targetType,
            target: input.target ?? null,
            parentJobId: input.parentJobId ?? null,
            originConversationId: input.originConversationId ?? null,
            linkedRefs: input.linkedRefs ?? [],
            mentionedHandles: input.mentionedHandles ?? [],
        };

        const { job, created } = await this.jobsRepository.createIfAbsent(values);
        if (created) {
            await this.events.record(job.id, 'job.queued', {
                message: `Job queued (${input.trigger}, ${role}) for ${sourceScope}#${input.issueNumber}${sourceScope === input.repositoryFullName && input.sourcePlugin === input.codePlugin ? '' : `, code in ${input.codePlugin}:${input.repositoryFullName}`}`,
                payload: {
                    trigger: input.trigger,
                    source: `${input.sourcePlugin}:${sourceScope}`,
                    code: `${input.codePlugin}:${input.repositoryFullName}`,
                    role,
                    actor: input.triggerActor ?? null,
                    parentJobId: input.parentJobId ?? null,
                    mentionedHandles: input.mentionedHandles ?? [],
                },
            });
            // Acknowledge on the host in the background: the request must not wait for (or fail on) a comment.
            void this.followUp.queued(job);
        }
        return { job, created };
    }

    /**
     * Spawn a sub-agent job delegated by a parent job. Enforces the repository's
     * sub-agent policy, the child limit and the cross-repository scope.
     */
    async spawnSubAgent(input: SpawnSubAgentInput): Promise<{ job: AgentJob | null; spawned: boolean; reason?: string }> {
        const parent = await this.getJobOrThrow(input.parentJobId);
        const parentScope = parent.sourceScope ?? parent.repositoryFullName;
        const config = applySnapshot(await this.configsRepository.findByScope(parent.sourcePlugin, parentScope), parent.policySnapshot);

        if (!config?.createSubAgents) {
            return { job: null, spawned: false, reason: 'sub-agents are disabled for this repository' };
        }

        const platform = input.sourcePlugin ?? parent.sourcePlugin;
        if (!input.viaLink) {
            try {
                assertInScope({ primary: parentScope, allowed: config.scopeRepositories ?? [] }, input.repositoryFullName);
            } catch {
                return { job: null, spawned: false, reason: `"${input.repositoryFullName}" is outside the agent scope` };
            }
        }

        const children = await this.jobsRepository.countChildren(input.parentJobId);
        if (children >= (config.maxSubAgents ?? 0)) {
            return { job: null, spawned: false, reason: `sub-agent limit (${config.maxSubAgents}) reached` };
        }

        // A sub-agent is a helper, not a recursion: only top-level jobs may start them.
        if (parent.parentJobId) return { job: null, spawned: false, reason: 'a sub-agent cannot start sub-agents' };

        const role = input.role && isAgentRole(input.role) ? input.role : (parent.role as AgentRole);
        // The target is judged by ITS repository's policy (and projects), like any other request.
        const kind = input.targetType ?? 'issue';
        const { policy, result, target } = await this.policies.decide({ source: platform, scope: input.repositoryFullName }, { number: input.issueNumber, kind }, 'other', role);
        if (!result.ok || !target) return { job: null, spawned: false, reason: result.ok ? 'no code repository to work in' : result.reason };
        const { job } = await this.createJob({
            repositoryFullName: target.repository,
            sourcePlugin: platform,
            sourceScope: input.repositoryFullName,
            codePlugin: target.codePlugin,
            issueNumber: input.issueNumber,
            issueTitle: input.title ?? `Sub-agent of ${parentScope}#${parent.issueNumber}`,
            baseRef: target.baseBranch ?? (target.repository === parent.repositoryFullName && target.codePlugin === parent.codePlugin ? parent.baseRef : null),
            prompt: input.prompt ?? null,
            trigger: 'sub_agent',
            triggerActor: parent.triggerActor,
            role,
            targetType: input.targetType ?? 'issue',
            parentJobId: parent.id,
            agentProvider: policy.agentProvider,
            agentModel: policy.agentModel,
            timeoutSeconds: policy.jobTimeoutSeconds,
            policySnapshot: { ...policy },
            idempotencyKey: `sub:${parent.id}:${children + 1}`,
        });

        await this.events.record(parent.id, 'job.sub_agent_spawned', {
            message: `Spawned sub-agent ${job.id}`,
            payload: { childJobId: job.id, repositoryFullName: input.repositoryFullName },
        });
        return { job, spawned: true };
    }

    /** Remember which assistant conversation asked for a job, so the chat and the job page can link back to each other. */
    async attachConversation(jobId: string, conversationId: string): Promise<void> {
        await this.jobsRepository.patch(jobId, { originConversationId: conversationId });
    }

    async listChildren(parentJobId: string): Promise<AgentJob[]> {
        return await this.jobsRepository.listChildren(parentJobId);
    }

    async getJobOrThrow(jobId: string): Promise<AgentJob> {
        const job = await this.jobsRepository.findById(jobId);
        if (!job) throw new NotFoundException(`Agent job ${jobId} not found`);
        return job;
    }

    async list(params: AgentJobListParams): Promise<{ jobs: AgentJob[]; total: number }> {
        return await this.jobsRepository.list(params);
    }

    /**
     * The server's queue view for the console: every queued job in claim order with its blockers and an estimated wait.
     * Recomputed per call from the durable queue, the concurrency counts and the recent successful run durations.
     */
    async queueView(input: { globalMax: number; now?: number }): Promise<ServerQueueView> {
        const now = input.now ?? Date.now();
        const [jobs, counts, recent] = await Promise.all([
            this.jobsRepository.listInStates(['QUEUED'], 500),
            this.jobsRepository.schedulingCounts(),
            this.jobsRepository.listFinishedSince(new Date(now - 7 * 24 * 3600 * 1000), 200),
        ]);
        const scopes = new Map<string, { sourcePlugin: string; scope: string }>();
        for (const job of jobs) {
            const scope = job.sourceScope ?? job.repositoryFullName;
            scopes.set(`${job.sourcePlugin}:${scope}`, { sourcePlugin: job.sourcePlugin, scope });
        }
        const configs = new Map<string, { maxConcurrentJobs?: number | null; agentModel?: string | null } | null>();
        await Promise.all(
            [...scopes.entries()].map(async ([key, where]) => {
                configs.set(key, await this.configsRepository.findByScope(where.sourcePlugin, where.scope).catch(() => null));
            }),
        );
        return buildServerQueue({
            jobs,
            counts,
            globalMax: input.globalMax,
            now,
            medianDurationMs: medianRunDurationMs(recent),
            environment: process.env,
            configFor: (job) => configs.get(`${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`) ?? null,
        });
    }

    async getEvents(jobId: string, afterSeq = 0, limit = 200, tail = false) {
        await this.getJobOrThrow(jobId);
        return await this.events.history(jobId, afterSeq, limit, tail);
    }

    /**
     * Request cancellation. Idempotent: cancelling an already-terminal job is a
     * no-op rather than an error.
     */
    async cancel(jobId: string, reason?: string, actor?: string | null): Promise<AgentJob> {
        const job = await this.getJobOrThrow(jobId);
        if (isTerminal(job.state)) {
            return job;
        }
        const from = AGENT_JOB_STATES.filter((state) => canTransition(state, 'CANCELLED'));
        const updated = await this.jobsRepository.transition(jobId, from, 'CANCELLED', {
            finishedAt: new Date(),
            failureKind: 'cancelled',
            failureMessage: reason ? `cancelled by ${actor ?? 'user'}: ${reason}` : `cancelled by ${actor ?? 'user'}`,
        });
        if (!updated) {
            const latest = await this.getJobOrThrow(jobId);
            if (isTerminal(latest.state)) return latest;
            throw new ConflictException('Job state changed while cancelling; retry');
        }
        this.reportToParent(updated);
        await this.events.record(jobId, 'job.cancelled', {
            level: 'warn',
            message: reason ? `Cancelled: ${reason}` : 'Cancelled',
            payload: { actor: actor ?? null },
        });
        void this.followUp.cancelled(updated);
        return updated;
    }

    /**
     * Answer a job the agent parked in WAITING_FOR_INPUT: queue a fresh attempt with the requester's
     * clarifications appended to the instructions the worker already builds.
     */
    async answer(jobId: string, answer: string, actor?: string | null, answers?: Record<string, unknown>): Promise<{ job: AgentJob }> {
        const job = await this.getJobOrThrow(jobId);
        if (job.state !== 'WAITING_FOR_INPUT') {
            throw new BadRequestException(`Job ${jobId} is not waiting for input (state: ${job.state})`);
        }
        // The questions live in the latest `agent.questions` event the worker recorded before the turn completed.
        const recent = await this.events.history(jobId, 0, 200, true);
        const latest = [...recent].reverse().find((event) => event.type === 'agent.questions');
        const raw = latest?.payload?.questions;
        const questions = Array.isArray(raw)
            ? raw.filter((question): question is string => typeof question === 'string' && question.trim().length > 0)
            : [];
        // A guided form: the structured answers are checked against what the agent really asked, here, never in the browser.
        const form = latest?.payload?.form ? parseQuestionForm(latest.payload.form).form : null;
        let body = answer.trim();
        if (answers && Object.keys(answers).length) {
            if (!form) throw new BadRequestException('This job did not ask a form: answer in text');
            const checked = validateAnswers(form, answers);
            if (!checked.ok) {
                const first = Object.entries(checked.errors)[0];
                throw new BadRequestException(`${first[0]}: ${first[1]}${Object.keys(checked.errors).length > 1 ? ` (and ${Object.keys(checked.errors).length - 1} more)` : ''}`);
            }
            body = [renderAnswers(form, checked.clean), answer.trim() ? `Also, in the requester's words:\n${answer.trim()}` : ''].filter(Boolean).join('\n\n');
        } else if (!body) {
            throw new BadRequestException('Answer the agent (text or the form)');
        }
        const questionList = questions.map((question, index) => `${index + 1}. ${question}`).join('\n');
        // A form's answers already carry their questions; a plain list needs them spelled out.
        const continuation = [
            form && answers ? '' : 'Clarifications from the requester:',
            '',
            ...(!(form && answers) && questionList ? [questionList, ''] : []),
            body,
            '',
            'Continue the task with this information. Do not ask again unless something material is still missing.',
        ].join('\n').trim();

        const updated = await this.jobsRepository.transition(jobId, ['WAITING_FOR_INPUT'], 'QUEUED', {
            agentHostUrl: null,
            workerId: null,
            lastHeartbeatAt: null,
            // An explicit prompt replaces the generated one; otherwise the worker adds `triggerRequest` as extra instruction.
            ...(job.prompt
                ? { prompt: `${job.prompt}\n\n${continuation}` }
                : { triggerRequest: [job.triggerRequest, continuation].filter(Boolean).join('\n\n') }),
        });
        if (!updated) {
            throw new ConflictException('Job state changed while answering; retry');
        }
        await this.events.record(jobId, 'job.input_provided', {
            message: 'The requester answered the agent',
            payload: { actor: actor ?? null, answerLength: answer.length },
        });
        return { job: updated };
    }

    /**
     * Autonomous mode: nobody will answer, so the platform continues the job itself. The same job runs again (new
     * container) with a note appended to what the agent is told. Returns false when the job is no longer in a state it can leave.
     */
    async requeueWithNote(job: AgentJob, from: AgentJob['state'][], note: string, message: string): Promise<boolean> {
        const updated = await this.jobsRepository.transition(job.id, from, 'QUEUED', {
            agentHostUrl: null,
            workerId: null,
            lastHeartbeatAt: null,
            ...(job.prompt ? { prompt: `${job.prompt}\n\n${note}` } : { triggerRequest: [job.triggerRequest, note].filter(Boolean).join('\n\n') }),
        });
        if (updated) await this.events.record(job.id, 'job.input_provided', { message, payload: { auto: true } });
        return Boolean(updated);
    }

    /**
     * The provider/model the current policy (and routing) would pick for this job's item, or null when it cannot be
     * read. A retry must not repeat the configuration that made the previous attempt fail.
     */
    private async currentChoice(job: AgentJob): Promise<{ agentProvider: string; agentModel: string | null } | null> {
        try {
            const { policy } = await this.policies.decide(
                { source: job.sourcePlugin, scope: job.sourceScope ?? job.repositoryFullName },
                { number: job.issueNumber, kind: job.targetType as 'issue' | 'pull_request' },
                'manual',
                (job.role ?? undefined) as AgentRole | undefined,
            );
            return { agentProvider: policy.agentProvider, agentModel: policy.agentModel };
        } catch {
            return null;
        }
    }

    /**
     * Retry creates a new job from the same context (a finished job is immutable
     * history). Only terminal jobs are eligible.
     */
    async retry(jobId: string, actor?: string | null, options: { note?: string; autonomy?: 'interactive' | 'autonomous' } = {}): Promise<{ job: AgentJob; created: boolean }> {
        const job = await this.getJobOrThrow(jobId);
        if (!isTerminal(job.state)) {
            throw new BadRequestException('Only finished jobs can be retried');
        }
        const choice = await this.currentChoice(job);
        const agentProvider = choice?.agentProvider ?? job.agentProvider;
        const agentModel = choice?.agentModel ?? job.agentModel;
        const base = job.policySnapshot ? { ...job.policySnapshot, agentProvider, agentModel } : job.policySnapshot;
        // A one-off autonomy rides in the snapshot: it wins over the project and the scopes, and survives the automatic reruns of this job.
        const policySnapshot = options.autonomy ? { ...(base ?? {}), autonomy: options.autonomy } : base;
        // The requester's feedback is part of the task the new run gets (appended to the prompt, or to the request the prompt is built from).
        const note = options.note?.trim().slice(0, 4000) ?? '';
        const feedback = note ? `Feedback from the requester on the previous attempt (act on it, do not repeat what it says was wrong):\n${note}` : '';
        const { job: created, created: isNew } = await this.createJob({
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
            agentProvider,
            agentModel,
            policySnapshot,
            triggerRequest: feedback && !job.prompt ? [job.triggerRequest, feedback].filter(Boolean).join('\n\n') : job.triggerRequest,
            timeoutSeconds: job.timeoutSeconds,
            role: job.role as AgentRole,
            targetType: job.targetType as 'issue' | 'pull_request',
            trigger: 'retry',
            triggerActor: actor ?? null,
            idempotencyKey: `retry:${jobId}:${Date.now()}`,
        });
        if (isNew) {
            const changed = agentProvider !== job.agentProvider || agentModel !== job.agentModel;
            await this.events.record(jobId, 'job.retried', {
                message: `Retried as ${created.id}${changed ? ` with the current policy: ${agentProvider}${agentModel ? ` · ${agentModel}` : ''}` : ''}${note ? ' with feedback' : ''}${options.autonomy === 'autonomous' ? ', fully autonomous' : ''}`,
                payload: { actor: actor ?? null, retryJobId: created.id, withNote: Boolean(note), autonomy: options.autonomy ?? null },
            });
        }
        return { job: created, created: isNew };
    }

    /**
     * Central transition used by the scheduler and worker. Records an event and
     * throws on a lost compare-and-set so callers never silently drop a change.
     */
    async transition(
        jobId: string,
        from: readonly AgentJobState[],
        to: AgentJobState,
        patch: Partial<NewAgentJob> = {},
        event?: {
            type?: string;
            message?: string;
            level?: 'debug' | 'info' | 'warn' | 'error';
            payload?: Record<string, unknown>;
        },
    ): Promise<AgentJob> {
        const updated = await this.jobsRepository.transition(jobId, from, to, patch);
        if (!updated) {
            const latest = await this.jobsRepository.findById(jobId);
            throw new ConflictException(
                `Job ${jobId} was not in ${from.join('|')} when transitioning to ${to} (current: ${latest?.state ?? 'missing'})`,
            );
        }
        await this.events.record(jobId, event?.type ?? `job.${to.toLowerCase()}`, {
            level: event?.level,
            message: event?.message ?? `State: ${to}`,
            payload: { ...(event?.payload ?? {}), previous: from, state: to },
        });
        if (to === 'RUNNING') void this.followUp.running(updated);
        this.reportToParent(updated);
        return updated;
    }

    /**
     * The parent's thread follows its sub-tasks: tell it when one starts, waits or ends (not on every internal step). The
     * event lands on the parent's own stream, so the open session sees the child's progress without a refresh.
     */
    private reportToParent(job: AgentJob): void {
        if (!job.parentJobId) return;
        if (job.state !== 'RUNNING' && job.state !== 'WAITING_FOR_INPUT' && !isTerminal(job.state)) return;
        void this.followUp.childrenReport(job.parentJobId);
        const name = job.issueTitle ?? `#${job.issueNumber}`;
        const what = job.state === 'RUNNING' ? 'started working' : job.state === 'WAITING_FOR_INPUT' ? 'is waiting for a person' : job.state === 'SUCCEEDED' ? 'finished' : job.state === 'CANCELLED' ? 'was cancelled' : job.state === 'TIMED_OUT' ? 'timed out' : 'failed';
        void this.events
            .record(job.parentJobId, 'job.sub_agent_update', {
                level: job.state === 'WAITING_FOR_INPUT' ? 'warn' : job.state === 'FAILED' || job.state === 'TIMED_OUT' ? 'error' : 'info',
                message: `Sub-agent “${name}” ${what}`,
                payload: { childJobId: job.id, childState: job.state, childTitle: job.issueTitle, href: `/jobs/${job.id}` },
            })
            .catch(() => undefined);
    }

    private deriveIdempotencyKey(input: CreateAgentJobInput): string {
        if (input.trigger === 'manual') {
            const seed = `${input.sourcePlugin}:${input.sourceScope ?? input.repositoryFullName}#${input.issueNumber}:${input.prompt ?? ''}:${input.idempotencyKey ?? ''}`;
            return `manual:${hash(seed)}`;
        }
        return `${input.trigger}:${input.sourcePlugin}:${input.sourceScope ?? input.repositoryFullName}#${input.issueNumber}`;
    }
}

function hash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 48);
}
