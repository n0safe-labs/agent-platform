import { Injectable, Logger, Optional } from '@nestjs/common';
import type { HostEvent } from '@agent-platform/plugin-sdk';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { InsightsService } from '@/modules/insights/insights.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { AgentJobsRepository, type AgentJob } from '../repositories/agent-jobs.repository';
import { AgentJobEventsService } from './agent-job-events.service';
import { AgentJobsService } from './agent-jobs.service';
import { CodeGateways, WorkGateways } from './repository-gateway';
import { branchOwner, decideFollowUp, isAgentBranch, prNumberFromUrl, renderFollowUpPrompt, renderGaveUpComment, roundsUsed, FAILING_CONCLUSIONS, type FailingCheck, type SkipCode } from '../utils/ci-followup';

export type CiCompletedEvent = Extract<HostEvent, { type: 'ci_completed' }>;

export interface CiFollowUpOutcome {
    /** True when the delivery was about a branch the platform owns: normal trigger evaluation stops. */
    handled: boolean;
    jobId?: string;
    reason?: string;
}

const MAX_CHAIN = 200;
const GAVE_UP_MARKER = (rootId: string) => `<!-- agent-platform:ci-gave-up:${rootId} -->`;

/**
 * When checks fail on a pull request an agent opened, starts a bounded follow-up run on the SAME branch. Off unless the
 * `agents.ciFollowUp` setting is on. Never throws: a webhook about CI must not fail because of it.
 */
@Injectable()
export class CiFollowUpService {
    private readonly logger = new Logger(CiFollowUpService.name);
    /** repository#branch -> when a follow-up last started (in memory: a restart only forgets a 2 minute window). */
    private readonly lastStarted = new Map<string, number>();

    constructor(
        private readonly jobsRepository: AgentJobsRepository,
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
        private readonly settings: SettingsService,
        private readonly code: CodeGateways,
        private readonly work: WorkGateways,
        @Optional() private readonly insights?: InsightsService,
    ) {}

    async onCompleted(event: CiCompletedEvent, now: number = Date.now()): Promise<CiFollowUpOutcome> {
        try {
            return await this.handle(event, now);
        } catch (error) {
            this.logger.warn(`CI follow-up for ${event.repository}@${event.branch} failed: ${sanitizeError(error)}`);
            return { handled: true, reason: `follow-up failed: ${sanitizeError(error)}` };
        }
    }

    private async handle(event: CiCompletedEvent, now: number): Promise<CiFollowUpOutcome> {
        if (!isAgentBranch(event.branch)) return { handled: false, reason: 'not an agent branch' };
        const published = await this.jobsRepository.findByBranch(event.repository, event.branch);
        if (!published.length) return { handled: false, reason: 'no job published this branch' };

        const root = await this.rootOf(published[0]);
        const chain = await this.chainOf(root);
        const owner = branchOwner(chain, event.branch, root);
        const failing = (FAILING_CONCLUSIONS as readonly string[]).includes(event.conclusion);
        // Every other outcome (success, cancelled...) is not worth a line on the job.
        if (!failing) return { handled: true, reason: `the checks ended as ${event.conclusion}` };

        const scope = owner.sourceScope ?? owner.repositoryFullName;
        const projectKey = `${owner.sourcePlugin}:${scope}`;
        const enabled = (await this.settings.getValue<boolean>('agents.ciFollowUp', projectKey).catch(() => false)) === true;
        const configured = Number(await this.settings.getValue<number>('agents.ciFollowUpRounds', projectKey).catch(() => 2));
        const maxRounds = Math.min(5, Math.max(1, Number.isFinite(configured) ? Math.trunc(configured) : 2));
        const prNumber = event.prNumbers[0] ?? prNumberFromUrl(owner.pullRequestUrl ?? root.pullRequestUrl);
        const key = `${event.repository}#${event.branch}`;
        // Only look the pull request up when a gate before it did not already settle the outcome.
        const prOpen = enabled ? await this.pullRequestOpen(owner, event) : false;

        const decision = decideFollowUp({
            branch: event.branch,
            conclusion: event.conclusion,
            enabled,
            maxRounds,
            prOpen,
            chain,
            lastStartedAt: this.lastStarted.get(key),
            now,
        });

        if (decision.action === 'skip') {
            await this.skipped(owner, event, decision.code, decision.reason);
            if (decision.code === 'rounds_exhausted' && roundsUsed(chain) > 0) await this.giveUp(owner, root, event, maxRounds, prNumber);
            return { handled: true, reason: decision.reason };
        }

        this.lastStarted.set(key, now);
        const checks = await this.failingChecks(owner, event);
        try {
            const { job, created } = await this.jobs.createJob({
                repositoryFullName: owner.repositoryFullName,
                sourcePlugin: owner.sourcePlugin,
                sourceScope: owner.sourceScope,
                codePlugin: owner.codePlugin,
                issueNumber: owner.issueNumber,
                issueTitle: owner.issueTitle,
                issueUrl: owner.issueUrl,
                // The checkout is the pull request's head: the branch itself.
                baseRef: event.branch,
                agentProvider: owner.agentProvider,
                agentModel: owner.agentModel,
                policySnapshot: owner.policySnapshot,
                timeoutSeconds: owner.timeoutSeconds,
                role: 'issue_solver',
                targetType: owner.targetType as 'issue' | 'pull_request',
                trigger: 'ci_fix',
                triggerActor: 'ci',
                triggerRequest: renderFollowUpPrompt({ failing: checks, round: decision.round, max: decision.max, branch: event.branch, headSha: event.headSha, runUrl: event.url }),
                parentJobId: owner.id,
                // One job per round of a pull request, however many deliveries race for it.
                idempotencyKey: `ci_fix:${root.id}:${decision.round}`,
            });
            if (!created) return { handled: true, jobId: job.id, reason: 'this round was already started' };
            await this.events.record(owner.id, 'ci.followup_started', {
                message: `Checks failed (${checks.map((check) => check.name).join(', ') || event.conclusion}): follow-up round ${decision.round} of ${decision.max} started as ${job.id}`,
                payload: { round: decision.round, max: decision.max, jobId: job.id, headSha: event.headSha, checks: checks.map((check) => check.name), url: event.url },
            });
            return { handled: true, jobId: job.id };
        } catch (error) {
            this.lastStarted.delete(key);
            throw error;
        }
    }

    private async rootOf(job: AgentJob): Promise<AgentJob> {
        let current = job;
        for (let depth = 0; depth < 25 && current.parentJobId; depth++) {
            const parent = await this.jobsRepository.findById(current.parentJobId);
            if (!parent) break;
            current = parent;
        }
        return current;
    }

    /** The root and everything below it (rounds and sub-agents). */
    private async chainOf(root: AgentJob): Promise<AgentJob[]> {
        const chain: AgentJob[] = [root];
        for (let index = 0; index < chain.length && chain.length < MAX_CHAIN; index++) {
            chain.push(...(await this.jobsRepository.listChildren(chain[index].id)));
        }
        return chain;
    }

    private async pullRequestOpen(owner: AgentJob, event: CiCompletedEvent): Promise<boolean> {
        if (event.prNumbers.length) return true;
        try {
            return Boolean(await this.code.for(owner.codePlugin).findOpenPullRequest(owner.repositoryFullName, event.branch));
        } catch (error) {
            this.logger.debug(`Could not look up the pull request of ${event.branch}: ${sanitizeError(error)}`);
            return false;
        }
    }

    /** Failing items with their summaries; best effort: the event alone still gives a usable task. */
    private async failingChecks(owner: AgentJob, event: CiCompletedEvent): Promise<FailingCheck[]> {
        try {
            const report = await this.insights?.checksFor({ repository: event.repository, codePlugin: owner.codePlugin, ref: event.headSha });
            const items = (report?.items ?? []).filter((item) => item.status === 'failure').map((item) => ({ name: item.name, summary: item.summary, url: item.url }));
            if (items.length) return items;
        } catch (error) {
            this.logger.debug(`Could not read the checks of ${event.headSha}: ${sanitizeError(error)}`);
        }
        return event.name ? [{ name: event.name, url: event.url }] : [];
    }

    private async skipped(owner: AgentJob, event: CiCompletedEvent, code: SkipCode, reason: string): Promise<void> {
        await this.events
            .record(owner.id, 'ci.followup_skipped', {
                level: 'debug',
                message: `Checks failed on ${event.branch}; no follow-up: ${reason}`,
                payload: { code, reason, headSha: event.headSha, conclusion: event.conclusion, url: event.url },
            })
            .catch((error) => this.logger.warn(`Could not record the skipped follow-up: ${sanitizeError(error)}`));
    }

    /** The last round did not fix it: say so once, on the pull request (the same comment is updated, never repeated). */
    private async giveUp(owner: AgentJob, root: AgentJob, event: CiCompletedEvent, max: number, prNumber: number | null): Promise<void> {
        if (!prNumber) return;
        try {
            const failing = await this.failingChecks(owner, event);
            const body = `${renderGaveUpComment({ botName: 'The agent', max, failing, runUrl: event.url })}\n\n${GAVE_UP_MARKER(root.id)}`;
            await this.work.for(owner.codePlugin).upsertComment(owner.repositoryFullName, prNumber, GAVE_UP_MARKER(root.id), body, undefined, 'pull_request');
        } catch (error) {
            this.logger.warn(`Could not post the follow-up summary on ${owner.repositoryFullName}#${prNumber}: ${sanitizeError(error)}`);
        }
    }
}
