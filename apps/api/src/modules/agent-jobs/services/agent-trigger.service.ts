import { createHash } from 'crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { ModuleRef } from '@nestjs/core';
import type { BotIdentity, HostEvent } from '@agent-platform/plugin-sdk';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { AUTOMATION_EVENTS, type AutomationEvents } from '@/modules/automations/automation-events';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { AgentWebhookDeliveriesRepository } from '../repositories/agent-webhook-deliveries.repository';
import { AgentJobsService } from './agent-jobs.service';
import { PolicyService } from '../policy/policy.service';
import { FollowUpService } from './follow-up.service';
import type { PolicyTrigger } from '../policy/policy';
import { evaluateTrigger, isAuthorizedActor, isCommand, type TriggerDecision, type TriggerPolicyConfig } from './agent-trigger-policy.service';
import { ACTIVE_STATES } from '../interfaces/agent-job-state';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import type { AgentRole } from '../utils/roles';
import { ProjectAccessService } from './project-access.service';
import { ReviewsService } from './reviews.service';
import { CapabilitiesService } from './capabilities.service';
import { parseReviewCommand } from '../utils/review-command';
import { CiFollowUpService } from './ci-followup.service';
import { CiInvestigationService } from './ci-investigation.service';
import {
    autoAssignJobKey,
    conflictJobKey,
    decideAutoAssign,
    decideAutoTriage,
    decideConflictResolution,
    decideQueueHead,
    normalizeMergeQueue,
    renderAutoAssignPrompt,
    renderConflictPrompt,
    renderTriagePrompt,
    triageRevisionKey,
    type MergeQueueChecks,
} from '../utils/ci-followup';
import { isAgentBranch } from '../utils/ci-followup';
import { SettingsService } from '@/modules/settings/settings.service';

export type DeliveryOutcome =
    | { status: 'created'; jobId: string; duplicate: boolean; role: AgentRole }
    /** The comment answered a job that was waiting for input: that job runs again, no new one starts. */
    | { status: 'answered'; jobId: string }
    /** A directory change (install, repository access...) was applied and the dashboard told. */
    | { status: 'refreshed'; reason: string }
    | { status: 'ignored' | 'rejected'; reason: string };

/** Triggers where a person asked for work by hand: a refusal must be explained, not left silent. */
const EXPLICIT_REQUESTS = new Set(['mention', 'issue_label', 'assigned', 'issue_comment']);

/** Refusals are namespaced so a forged bad-signature copy can never block the real delivery of the same body. */
const refusedDeliveryId = (source: string, rawBody: string): string =>
    `${source}:refused:${createHash('sha256').update(rawBody).digest('hex').slice(0, 32)}`;

const POLICY_TRIGGER: Record<string, PolicyTrigger> = {
    mention: 'mention',
    issue_comment: 'mention',
    issue_label: 'label',
    assigned: 'assignment',
};

const MAX_REQUEST_CHARS = 4000;
/** How long after its last job a thread still counts as "the bot's conversation". */
const REPLY_WINDOW_MS = 14 * 24 * 3600 * 1000;

/** The person's own words: the comment minus the bot's handle(s). Null when nothing but the handle was said. */
export function requestText(text: string | undefined, handles: readonly string[]): string | null {
    if (!text) return null;
    let out = text;
    for (const handle of handles) out = out.replace(new RegExp(`${handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'gi'), ' ');
    out = out.replace(/[ \t]+/g, ' ').trim();
    return out ? out.slice(0, MAX_REQUEST_CHARS) : null;
}

/** What follows the agent command (`/agent run fix the flaky test` -> `fix the flaky test`). Null when nothing follows. */
export function commandText(text: string | undefined, command: string): string | null {
    if (!text || !isCommand(text, command)) return null;
    const rest = text.trim().slice(command.trim().length).trim();
    return rest ? rest.slice(0, MAX_REQUEST_CHARS) : null;
}

/**
 * Turns the events a work-source plugin produces into durable jobs. Deliberately idempotent: the delivery ledger is
 * written before anything else happens, so a repeated delivery can never start a second job.
 */
@Injectable()
export class AgentTriggerService {
    private readonly logger = new Logger(AgentTriggerService.name);
    /** The merge worker is slow by nature; never let two ticks merge the same queue. */
    private advancingQueues = false;

    constructor(
        private readonly configsRepository: AgentRepositoryConfigsRepository,
        private readonly deliveries: AgentWebhookDeliveriesRepository,
        private readonly jobs: AgentJobsService,
        private readonly registry: PluginRegistry,
        private readonly platformEvents: PlatformEventsService,
        private readonly policies: PolicyService,
        private readonly followUp: FollowUpService,
        private readonly jobsRepository: AgentJobsRepository,
        @Optional() private readonly access?: ProjectAccessService,
        @Optional() private readonly reviews?: ReviewsService,
        @Optional() private readonly capabilities?: CapabilitiesService,
        @Optional() private readonly ciFollowUp?: CiFollowUpService,
        @Optional() private readonly ciInvestigation?: CiInvestigationService,
        @Optional() private readonly settings?: SettingsService,
        @Optional() private readonly moduleRef?: ModuleRef,
    ) {}

    /** The automations module, when this deployment installed it; the token keeps this file off its module graph. */
    private automations(): AutomationEvents | null {
        try {
            return this.moduleRef?.get<AutomationEvents>(AUTOMATION_EVENTS, { strict: false }) ?? null;
        } catch {
            return null;
        }
    }

    /** Forwards an event to the automations engine without ever failing the delivery. */
    private async forwardAutomation(run: (events: AutomationEvents) => Promise<void>): Promise<void> {
        const events = this.automations();
        if (!events) return;
        try {
            await run(events);
        } catch (error) {
            this.logger.warn(`Automation hook failed: ${sanitizeError(error)}`);
        }
    }

    /** The bot as the platform the event came from sees it (null before it exists or when the platform is disabled). */
    private async currentBot(source: string): Promise<BotIdentity | null> {
        try {
            const { plugin, ctx } = await this.registry.platform(source);
            return await plugin.getBot(ctx);
        } catch (error) {
            // Its handles drive every trigger: without them deliveries look like they "did not match", so say why.
            this.logger.warn(`Could not read the ${source} bot (mentions, labels and assignment cannot match): ${sanitizeError(error)}`);
            return null;
        }
    }

    /**
     * The latest job on this item is parked waiting for an answer (not for an administrator's access decision) and an
     * authorized person commented: their words are the answer. Same job, run again, like answering in the dashboard.
     */
    private async answerWaitingJob(source: string, event: Extract<HostEvent, { type: 'work' }>, policy: TriggerPolicyConfig): Promise<DeliveryOutcome | null> {
        const { trigger, work } = event;
        const isComment = trigger.event === 'issue_comment' || trigger.event === 'pull_request_review_comment';
        if (!policy.enabled || !isComment || trigger.action !== 'created' || !trigger.commentBody?.trim()) return null;
        if (!isAuthorizedActor(trigger, policy)) return null;
        const latest = await this.jobsRepository.latestForItem(source, work.scope, work.number);
        if (!latest || latest.state !== 'WAITING_FOR_INPUT') return null;
        if (await this.access?.hasPending(latest.id)) return { status: 'ignored', reason: 'the job is waiting for an administrator to decide on repository access' };
        if (await this.capabilities?.hasPending(latest.id)) return { status: 'ignored', reason: 'the job is waiting for an administrator to decide on what the agent asked for' };
        const words = requestText(trigger.commentBody, policy.mentionHandles) ?? trigger.commentBody.trim().slice(0, MAX_REQUEST_CHARS);
        try {
            await this.jobs.answer(latest.id, words, trigger.actor);
        } catch (error) {
            // Lost a race with a cancel or a dashboard answer: the comment is just a comment.
            this.logger.debug(`Reply did not answer job ${latest.id}: ${sanitizeError(error)}`);
            return null;
        }
        await this.deliveries.attachJob(event.deliveryId, latest.id);
        return { status: 'answered', jobId: latest.id };
    }

    /**
     * Without a mention, a new comment from an authorized person on an issue/PR the bot already worked on (and is not
     * working on right now) continues that work. Cheap pre-checks happen here; the policy decides the rest.
     */
    private async replyDecision(source: string, event: Extract<HostEvent, { type: 'work' }>, policy: TriggerPolicyConfig): Promise<TriggerDecision | null> {
        const { trigger, work } = event;
        const isComment = trigger.event === 'issue_comment' || trigger.event === 'pull_request_review_comment';
        if (!isComment || trigger.action !== 'created' || !trigger.commentBody?.trim()) return null;
        if (!isAuthorizedActor(trigger, policy)) return null;
        const latest = await this.jobsRepository.latestForItem(source, work.scope, work.number);
        if (!latest || (ACTIVE_STATES as readonly string[]).includes(latest.state)) return null;
        if (Date.now() - latest.createdAt.getTime() > REPLY_WINDOW_MS) return null;
        return {
            decision: 'create',
            trigger: 'issue_comment',
            role: latest.role as AgentRole,
            idempotencyKey: `delivery:${event.deliveryId}`,
            mentionedHandles: [],
        };
    }

    /**
     * A delivery refused before it could be parsed (bad signature, bad body) is still written to the ledger: an operator
     * with a wrong secret sees the refusal on the dashboard instead of silence.
     */
    async recordRefused(source: string, input: { headers: Record<string, string | undefined>; rawBody: string; reason: string }): Promise<void> {
        const deliveryId = refusedDeliveryId(source, input.rawBody);
        const known = input.headers['x-github-delivery'];
        const event = input.headers['x-github-event'] ?? 'refused';
        try {
            await this.deliveries.record({ deliveryId, sourcePlugin: source, event, action: null });
            await this.deliveries.settle(deliveryId, 'rejected', `${input.reason}${known ? ` (delivery ${known})` : ''}`);
        } catch (error) {
            this.logger.warn(`Could not record refused delivery from ${source}: ${sanitizeError(error)}`);
        }
    }

    /** `source` is the platform plugin the delivery arrived on (the webhook route knows it; plugins never have to say). */
    async handleHostEvent(event: HostEvent, source: string): Promise<DeliveryOutcome> {
        const firstSeen = await this.deliveries.record({
            deliveryId: event.deliveryId,
            sourcePlugin: source,
            event: event.type === 'work' ? event.trigger.event : event.type,
            action: event.type === 'work' ? event.trigger.action : null,
            repositoryFullName: event.type === 'work' ? event.work.scope : event.type === 'ci_completed' ? event.repository : null,
        });
        if (!firstSeen) {
            this.logger.log(`Duplicate delivery ${event.deliveryId} ignored`);
            return { status: 'ignored', reason: 'duplicate delivery' };
        }
        // Every later return goes through `settle`, so the ledger always says what happened and why.
        const settle = async <T extends DeliveryOutcome>(outcome: T): Promise<T> => {
            const reason = 'reason' in outcome ? (outcome.reason ?? null) : null;
            const jobId = 'jobId' in outcome ? outcome.jobId : null;
            await this.deliveries
                .settle(event.deliveryId, outcome.status, reason, jobId)
                .catch((error) => this.logger.warn(`Could not record delivery ${event.deliveryId}: ${sanitizeError(error)}`));
            return outcome;
        };

        try {
            return await this.process(event, source, settle);
        } catch (error) {
            // Something blew up mid-pipeline: say so on the row, instead of leaving it at "Received" forever.
            await settle({ status: 'rejected', reason: `processing failed: ${sanitizeError(error)}` });
            throw error;
        }
    }

    /**
     * Automatic triage of newly opened or edited issues: opt-in per project (`github.autoTriage`), bounded per repository
     * per rolling day, deduplicated by issue revision. Never throws: a webhook must not fail because of it.
     */
    private async autoTriage(
        event: Extract<HostEvent, { type: 'work' }>,
        source: string,
        bot: BotIdentity | null,
    ): Promise<{ jobId: string; created: boolean } | { reason: string } | null> {
        const { trigger, work } = event;
        if (trigger.event !== 'issues' || (trigger.action !== 'opened' && trigger.action !== 'edited')) return null;
        if (!this.settings) return null;
        const projectKey = `${source}:${work.scope}`;
        try {
            const enabled = (await this.settings.getValue<boolean>('github.autoTriage', projectKey).catch(() => false)) === true;
            if (!enabled) return { reason: 'automatic triage is off for this project' };
            const requiredLabels = ((await this.settings.getValue<string[]>('github.autoTriageLabels', projectKey).catch(() => [])) ?? []).filter((label) => typeof label === 'string' && label.length > 0);
            const configured = Number(await this.settings.getValue<number>('github.autoTriageMaxPerDay', projectKey).catch(() => 10));
            const maxPerDay = Math.min(50, Math.max(1, Number.isFinite(configured) ? Math.trunc(configured) : 10));

            // The revision and author come from the host: the delivery only carries the sender, not who opened the issue.
            const revision = await this.registry
                .platform(source)
                .then(({ plugin, ctx }) => plugin.operations?.issueRevision?.(ctx, work.scope, work.number) ?? null)
                .catch(() => null);
            const logins = new Set(
                [bot?.botLogin, bot?.speakerLogin, ...(bot?.mentionHandles ?? [])]
                    .filter((login): login is string => typeof login === 'string' && login.length > 0)
                    .map((login) => login.toLowerCase()),
            );
            const author = revision?.author ?? null;
            const botAuthor = Boolean(author && (author.endsWith('[bot]') || logins.has(author.toLowerCase())));
            const key = revision ? triageRevisionKey(source, work.scope, work.number, revision.updatedAt) : null;
            const alreadyTriaged = key ? Boolean(await this.jobsRepository.findByIdempotencyKey(key)) : false;

            const decision = decideAutoTriage({
                enabled,
                action: trigger.action,
                isPullRequest: revision?.isPullRequest ?? false,
                botAuthor,
                labels: work.labels ?? [],
                requiredLabels,
                revision: revision?.updatedAt ?? null,
                alreadyTriaged,
                today: await this.countAutoTriages(source, work.scope),
                maxPerDay,
            });
            if (decision.action === 'skip') return { reason: `automatic triage skipped: ${decision.reason}` };

            const title = work.title ?? `issue #${work.number}`;
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: work.scope,
                sourcePlugin: source,
                sourceScope: work.scope,
                codePlugin: source,
                issueNumber: work.number,
                issueTitle: title,
                issueUrl: work.url ?? null,
                prompt: renderTriagePrompt({ repositoryFullName: work.scope, number: work.number, title, url: work.url ?? null }),
                trigger: 'manual',
                // Marks the job as automatic: the daily cap counts this actor, and people's manual triages never do.
                triggerActor: 'auto-triage',
                role: 'issue_triage',
                targetType: 'issue',
                idempotencyKey: triageRevisionKey(source, work.scope, work.number, decision.revision),
            });
            return { jobId: job.id, created };
        } catch (error) {
            this.logger.warn(`Automatic triage for ${source}:${work.scope}#${work.number} failed: ${sanitizeError(error)}`);
            return { reason: `automatic triage failed: ${sanitizeError(error)}` };
        }
    }

    /** Automatic triages this repository started in the rolling day (the actor marks them; manual triages never count). */
    private async countAutoTriages(source: string, scope: string, now: number = Date.now()): Promise<number> {
        // ponytail: the repository has no role-filtered count yet; a bounded recent page is enough for a per-day cap.
        const { jobs } = await this.jobsRepository.list({ repositoryFullName: scope, limit: 200 });
        const since = now - 24 * 3600 * 1000;
        return jobs.filter((job) => job.sourcePlugin === source && job.role === 'issue_triage' && job.triggerActor === 'auto-triage' && job.createdAt.getTime() >= since).length;
    }

    /**
     * A pull request the host says conflicts gets one solver job per head commit. GitHub computes `mergeable`
     * asynchronously, so `null` is "ask again later", never a conflict.
     */
    private async autoResolveConflicts(event: Extract<HostEvent, { type: 'work' }>, source: string): Promise<{ jobId: string; created: boolean } | { reason: string } | null> {
        const { work, trigger } = event;
        if (work.targetType !== 'pull_request') return null;
        if (!['opened', 'reopened', 'synchronize', 'ready_for_review', 'edited'].includes(trigger.action)) return null;
        try {
            const { plugin } = await this.registry.platform(source);
            const insight = plugin.codeHost?.gateway.insight;
            if (!insight) return null;
            const detail = await insight.getPullRequest({ repository: work.scope, number: work.number }).catch(() => null);
            const decision = decideConflictResolution({ mergeable: detail?.mergeable ?? null, headSha: detail?.headSha ?? null });
            if (decision.action === 'skip') return { reason: `conflict resolution skipped: ${decision.reason}` };
            const title = work.title?.trim() || detail?.title || `pull request #${work.number}`;
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: work.scope,
                sourcePlugin: source,
                sourceScope: work.scope,
                codePlugin: source,
                issueNumber: work.number,
                issueTitle: `Resolve conflicts on pull request #${work.number}: ${title}`,
                issueUrl: work.url ?? detail?.url ?? null,
                prompt: renderConflictPrompt({ repositoryFullName: work.scope, number: work.number, title, url: work.url ?? detail?.url ?? null, baseRef: detail?.baseRef, headSha: decision.headSha }),
                trigger: 'pull_request',
                // Marks the job as automatic: the daily counts of manual work never include it.
                triggerActor: 'auto-conflict',
                role: 'issue_solver',
                targetType: 'pull_request',
                target: { type: 'pull_request', number: work.number },
                idempotencyKey: conflictJobKey(source, work.scope, work.number, decision.headSha),
            });
            return { jobId: job.id, created };
        } catch (error) {
            this.logger.warn(`Conflict resolution for ${source}:${work.scope}#${work.number} failed: ${sanitizeError(error)}`);
            return { reason: `conflict resolution failed: ${sanitizeError(error)}` };
        }
    }

    /**
     * Applying the project's hand-off label assigns the bot and starts one solve job per issue revision, bounded per
     * repository per rolling day. Never throws: a webhook must not fail because of it.
     */
    private async autoAssignLabel(event: Extract<HostEvent, { type: 'work' }>, source: string, bot: BotIdentity | null): Promise<{ jobId: string; created: boolean } | { reason: string } | null> {
        const { work, trigger } = event;
        if (trigger.action !== 'labeled') return null;
        if (!this.settings) return null;
        const projectKey = `${source}:${work.scope}`;
        try {
            const configuredLabel = await this.settings.getValue<string>('github.autoAssignLabel', projectKey).catch(() => '');
            const label = typeof configuredLabel === 'string' ? configuredLabel : '';
            if (!label.trim()) return null;
            const configured = Number(await this.settings.getValue<number>('github.autoAssignMaxPerDay', projectKey).catch(() => 5));
            const maxPerDay = Math.min(20, Math.max(1, Number.isFinite(configured) ? Math.trunc(configured) : 5));
            const revision = await this.registry
                .platform(source)
                .then(({ plugin, ctx }) => plugin.operations?.issueRevision?.(ctx, work.scope, work.number) ?? null)
                .catch(() => null);
            const logins = new Set(
                [bot?.botLogin, bot?.speakerLogin, ...(bot?.mentionHandles ?? [])]
                    .filter((login): login is string => typeof login === 'string' && login.length > 0)
                    .map((login) => login.toLowerCase()),
            );
            const author = revision?.author ?? null;
            const botAuthor = Boolean(author && (author.endsWith('[bot]') || logins.has(author.toLowerCase())));
            const key = revision ? autoAssignJobKey(source, work.scope, work.number, revision.updatedAt) : null;
            const alreadyStarted = key ? Boolean(await this.jobsRepository.findByIdempotencyKey(key)) : false;
            const decision = decideAutoAssign({
                label,
                action: trigger.action,
                appliedLabel: trigger.label ?? null,
                isPullRequest: revision?.isPullRequest ?? work.targetType === 'pull_request',
                botAuthor,
                assignee: bot?.assignee?.login ?? null,
                revision: revision?.updatedAt ?? null,
                alreadyStarted,
                today: await this.countAutoAssigns(source, work.scope),
                maxPerDay,
            });
            if (decision.action === 'skip') return { reason: `automatic assignment skipped: ${decision.reason}` };

            const { plugin, ctx } = await this.registry.platform(source);
            // The assignment is idempotent on the host; doing it before the job means a failed job still leaves the issue owned.
            if (plugin.operations?.setItemAssignee) await plugin.operations.setItemAssignee(ctx, work.scope, work.number, decision.assignee, 'add');

            const title = work.title?.trim() || `issue #${work.number}`;
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: work.scope,
                sourcePlugin: source,
                sourceScope: work.scope,
                codePlugin: source,
                issueNumber: work.number,
                issueTitle: title,
                issueUrl: work.url ?? null,
                prompt: renderAutoAssignPrompt({ repositoryFullName: work.scope, number: work.number, title, url: work.url ?? null }),
                trigger: 'issue_label',
                triggerActor: 'auto-assign',
                role: 'issue_solver',
                targetType: 'issue',
                idempotencyKey: autoAssignJobKey(source, work.scope, work.number, decision.revision),
            });
            return { jobId: job.id, created };
        } catch (error) {
            this.logger.warn(`Automatic assignment for ${source}:${work.scope}#${work.number} failed: ${sanitizeError(error)}`);
            return { reason: `automatic assignment failed: ${sanitizeError(error)}` };
        }
    }

    /** Automatic label hand-offs this repository started in the rolling day. */
    private async countAutoAssigns(source: string, scope: string, now: number = Date.now()): Promise<number> {
        const { jobs } = await this.jobsRepository.list({ repositoryFullName: scope, limit: 200 });
        const since = now - 24 * 3600 * 1000;
        return jobs.filter((job) => job.sourcePlugin === source && job.triggerActor === 'auto-assign' && job.createdAt.getTime() >= since).length;
    }

    /**
     * Background merge worker: for every repository with a queue, look at the head pull request only. It merges when the
     * host says it can and its checks are green; a conflict or a failed check stops that queue where it is. One head per
     * queue per tick keeps the work bounded.
     */
    // ponytail: the queue is a project setting (and a global index of repositories), so it needs no migration and is audited
    // by settings; move it to a table when queues need per-entry history or more than a few hundred entries.
    @Interval(60_000)
    async advanceMergeQueues(): Promise<void> {
        if (!this.settings || this.advancingQueues) return;
        this.advancingQueues = true;
        try {
            const raw = await this.settings.getValue<string[]>('github.mergeQueueRepositories', 'global').catch(() => []);
            for (const entry of (Array.isArray(raw) ? raw : []).slice(0, 10)) {
                const separator = entry.indexOf(':');
                if (separator <= 0) continue;
                const source = entry.slice(0, separator);
                const repository = entry.slice(separator + 1);
                try {
                    await this.advanceMergeQueue(source, repository);
                } catch (error) {
                    this.logger.warn(`Merge queue for ${entry} failed: ${sanitizeError(error)}`);
                }
            }
        } finally {
            this.advancingQueues = false;
        }
    }

    private async advanceMergeQueue(source: string, repository: string): Promise<void> {
        if (!this.settings) return;
        const scope = `${source}:${repository}`;
        const queue = normalizeMergeQueue(await this.settings.getValue<string[]>('github.mergeQueue', scope).catch(() => []));
        if (!queue.length) return;
        const head = queue[0];
        const { plugin, ctx } = await this.registry.platform(source);
        const insight = plugin.codeHost?.gateway.insight;
        if (!insight || !plugin.operations?.mergePullRequest) return;
        const detail = await insight.getPullRequest({ repository, number: head }).catch(() => null);
        const decision = decideQueueHead({ queue, mergeable: detail?.mergeable ?? null, checks: (detail?.checks ?? null) as MergeQueueChecks, state: detail?.state ?? null });
        if (decision.action === 'merge') {
            await plugin.operations.mergePullRequest(ctx, repository, head, { method: 'merge' });
            await this.settings.set('github.mergeQueue', scope, queue.slice(1).map(String), 'merge-queue');
            this.logger.log(`Merge queue ${scope}: merged #${head}`);
        } else if (decision.action === 'drop') {
            await this.settings.set('github.mergeQueue', scope, queue.slice(1).map(String), 'merge-queue');
        } else if (decision.action === 'stop') {
            this.logger.warn(`Merge queue ${scope}: stopped, ${decision.reason}`);
        }
    }

    /** The rest of the pipeline, kept apart so a throw can be written to the ledger before it reaches the caller. */
    private async process(
        event: HostEvent,
        source: string,
        settle: <T extends DeliveryOutcome>(outcome: T) => Promise<T>,
    ): Promise<DeliveryOutcome> {
        if (event.type === 'ignored') return await settle({ status: 'ignored', reason: event.reason });
        if (event.type === 'directory-changed') {
            // The plugin already refreshed its directory; tell the dashboard so it updates live (no "sync" button).
            this.platformEvents.emit('directory', event.reason);
            return await settle({ status: 'refreshed', reason: event.reason });
        }

        // Finished checks are not requests: they may continue an agent's own pull request, or investigate a failure on
        // the default branch. An agent branch never starts an investigation, and the default branch never a follow-up.
        if (event.type === 'ci_completed') {
            await this.forwardAutomation((events) => events.handleCiCompleted(event, source));
            const outcome = (await this.ciFollowUp?.onCompleted(event)) ?? { handled: true, reason: 'CI follow-up is not available' };
            if (outcome.jobId) return await settle({ status: 'created', jobId: outcome.jobId, duplicate: false, role: 'issue_solver' });
            const investigation = isAgentBranch(event.branch) ? null : await this.ciInvestigation?.onCompleted(event, source);
            if (investigation?.jobId) return await settle({ status: 'created', jobId: investigation.jobId, duplicate: !investigation.created, role: 'investigator' });
            return await settle({ status: 'ignored', reason: investigation?.reason ?? outcome.reason ?? 'checks finished' });
        }

        const { work, trigger } = event;
        await this.forwardAutomation((events) => events.handleIssueEvent(event, source));
        const config = await this.configsRepository.findByScope(source, work.scope);
        // The bot's handles and labels come from the registered bot itself (never from typed settings).
        const bot = await this.currentBot(source);
        const policy: TriggerPolicyConfig = {
            enabled: config?.enabled ?? false,
            triggerLabel: bot?.triggerLabel ?? config?.triggerLabel ?? 'agent-ready',
            triggerOnIssueOpened: config?.triggerOnIssueOpened ?? false,
            commentCommand: config?.commentCommand ?? '/agent run',
            allowedActors: config?.allowedActors ?? [],
            mentionHandles: bot ? bot.mentionHandles : (config?.mentionHandles ?? []),
            reviewLabel: bot?.triageLabel ?? config?.reviewLabel ?? undefined,
            botAssigneeId: bot?.assignee?.id ?? null,
            autoReviewPullRequests: config?.autoReviewPullRequests ?? false,
        };

        // A person answering the agent's question on the thread continues THAT job, whatever else the comment says.
        const answered = await this.answerWaitingJob(source, event, policy);
        if (answered) return await settle(answered);

        let decision: TriggerDecision = evaluateTrigger(trigger, policy, {
            deliveryId: event.deliveryId,
            repositoryFullName: work.scope,
            issueNumber: work.number,
        });

        // A reply on a thread the bot already worked on can continue that work when the policy opts in (see replyDecision).
        let isReply = false;
        if (decision.decision === 'ignore') {
            const reply = await this.replyDecision(source, event, policy);
            if (reply) {
                decision = reply;
                isReply = true;
            }
        }

        // Automatic triage of a new or edited issue is independent of the conversation triggers: it starts one read-only
        // job when nothing explicit starts work, or records why not.
        let autoReason: string | null = null;
        if (decision.decision !== 'create') {
            const auto = await this.autoTriage(event, source, bot);
            if (auto && 'jobId' in auto) {
                return await settle({ status: 'created', jobId: auto.jobId, duplicate: !auto.created, role: 'issue_triage' });
            }
            autoReason = auto && 'reason' in auto ? auto.reason : null;

            // A conflicting pull request gets one solver per head commit; a handed-off label one solver per revision.
            const conflict = await this.autoResolveConflicts(event, source);
            if (conflict && 'jobId' in conflict) {
                return await settle({ status: 'created', jobId: conflict.jobId, duplicate: !conflict.created, role: 'issue_solver' });
            }
            const handoff = await this.autoAssignLabel(event, source, bot);
            if (handoff && 'jobId' in handoff) {
                return await settle({ status: 'created', jobId: handoff.jobId, duplicate: !handoff.created, role: 'issue_solver' });
            }
            autoReason = autoReason ?? (conflict && 'reason' in conflict ? conflict.reason : null) ?? (handoff && 'reason' in handoff ? handoff.reason : null);
        }

        if (decision.decision !== 'create') {
            this.logger.log(`Delivery ${event.deliveryId} ${decision.decision}: ${decision.reason}`);
            return await settle({ status: decision.decision === 'ignore' ? 'ignored' : 'rejected', reason: autoReason ?? decision.reason });
        }

        // A reply is not a mention: `followReplies` already allowed it, so no trigger allow-list applies (the other rules do).
        const policyTrigger: PolicyTrigger = isReply ? 'other' : (POLICY_TRIGGER[decision.trigger] ?? 'other');
        // The policy (repository, narrowed by the projects the item belongs to) has the last word on what the bot may take.
        const { policy: effective, result, target } = await this.policies.decide(
            { source, scope: work.scope },
            { number: work.number, kind: work.targetType, labels: work.labels ?? [] },
            policyTrigger,
            decision.role,
        );
        if (!result.ok) {
            this.logger.log(`Delivery ${event.deliveryId} refused by policy: ${result.reason}`);
            // Someone asked explicitly (mention, label, assignment): say why not instead of staying silent.
            if (EXPLICIT_REQUESTS.has(decision.trigger) && !isReply) {
                void this.followUp.refused({ source, scope: work.scope, number: work.number, commentId: work.commentId, kind: work.targetType }, result.reason, effective.followUp);
            }
            return await settle({ status: 'ignored', reason: result.reason });
        }

        // Replies are opt-in per policy; everything else was already allowed by `decide`.
        if (isReply && !effective.followReplies) return await settle({ status: 'ignored', reason: 'replies do not start work here (follow replies is off)' });

        if (!target) return await settle({ status: 'ignored', reason: 'no code repository to work in' });

        // "review release v1.4", "test on staging": a review or test run of something else, answered on this thread.
        if (this.reviews && (decision.trigger === 'mention' || decision.trigger === 'issue_comment') && !isReply) {
            const asked = decision.trigger === 'mention' ? requestText(trigger.commentBody ?? trigger.body, decision.mentionedHandles) : commandText(trigger.commentBody ?? trigger.body, policy.commentCommand);
            const command = parseReviewCommand(asked, { number: work.number, kind: work.targetType });
            if (command) {
                try {
                    const { job: reviewJob, created: reviewCreated } = await this.reviews.request({ platform: source, scope: work.scope, target: command.target, mode: command.test ? 'test' : 'review', environment: command.environment ?? undefined, focus: command.focus ?? undefined, reportTo: work.number }, trigger.actor ?? 'comment');
                    await this.deliveries.attachJob(event.deliveryId, reviewJob.id);
                    return await settle({ status: 'created', jobId: reviewJob.id, duplicate: !reviewCreated, role: reviewJob.role as AgentRole });
                } catch (error) {
                    this.logger.warn(`Review command on ${source}:${work.scope}#${work.number} refused: ${sanitizeError(error)}`);
                    return await settle({ status: 'ignored', reason: sanitizeError(error) });
                }
            }
        }

        const { job, created } = await this.jobs.createJob({
            // The code lives where the binding says (or in the platform's own repository); the answer goes back to the source.
            repositoryFullName: target.repository,
            sourcePlugin: source,
            sourceScope: work.scope,
            codePlugin: target.codePlugin,
            issueNumber: work.number,
            issueTitle: work.title,
            issueUrl: work.url,
            // For a PR the base is resolved from the PR itself (refs/pull/N/head); the repo default is used otherwise.
            baseRef: work.targetType === 'pull_request' ? null : (target.baseBranch ?? (target.via === 'same-platform' ? config?.baseBranch : null) ?? null),
            agentProvider: effective.agentProvider,
            agentModel: effective.agentModel,
            timeoutSeconds: effective.jobTimeoutSeconds,
            triggerCommentId: work.commentId ?? null,
            // What the person actually asked: the mention text, a reply's words, or what follows the command.
            triggerRequest:
                decision.trigger === 'mention' || isReply
                    ? requestText(trigger.commentBody ?? trigger.body, decision.mentionedHandles)
                    : decision.trigger === 'issue_comment'
                      ? commandText(trigger.commentBody ?? trigger.body, policy.commentCommand)
                      : null,
            policySnapshot: { ...effective },
            trigger: decision.trigger,
            triggerActor: trigger.actor,
            role: decision.role,
            targetType: work.targetType,
            mentionedHandles: decision.mentionedHandles,
            idempotencyKey: decision.idempotencyKey,
        });

        await this.deliveries.attachJob(event.deliveryId, job.id);
        return await settle({ status: 'created', jobId: job.id, duplicate: !created, role: decision.role });
    }
}
