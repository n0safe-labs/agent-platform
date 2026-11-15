import { Injectable, Logger } from '@nestjs/common';
import type { HostEvent } from '@agent-platform/plugin-sdk';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { SettingsService } from '@/modules/settings/settings.service';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentJobsService } from './agent-jobs.service';
import { ACTIVE_STATES } from '../interfaces/agent-job-state';
import { decideInvestigation, renderInvestigationPrompt } from '../utils/ci-followup';

export type CiCompletedEvent = Extract<HostEvent, { type: 'ci_completed' }>;

export interface CiInvestigationOutcome {
    jobId?: string;
    created?: boolean;
    /** Why nothing was started. The caller writes it to the webhook ledger, so a skip is never silent. */
    reason?: string;
}

const DAY_MS = 24 * 3600 * 1000;
const DEFAULT_MAX_PER_DAY = 3;

/**
 * Starts an investigator when checks fail on the default branch. Off unless `ci.investigateFailures` is on for the
 * project. Bounded per repository per rolling day, and one investigation per workflow at a time. Never throws: a
 * webhook about CI must not fail because of it.
 */
@Injectable()
export class CiInvestigationService {
    private readonly logger = new Logger(CiInvestigationService.name);

    constructor(
        private readonly jobsRepository: AgentJobsRepository,
        private readonly jobs: AgentJobsService,
        private readonly settings: SettingsService,
    ) {}

    async onCompleted(event: CiCompletedEvent, source: string, now: number = Date.now()): Promise<CiInvestigationOutcome> {
        try {
            return await this.handle(event, source, now);
        } catch (error) {
            this.logger.warn(`CI investigation for ${event.repository}@${event.branch} failed: ${sanitizeError(error)}`);
            return { reason: `CI investigation failed: ${sanitizeError(error)}` };
        }
    }

    private async handle(event: CiCompletedEvent, source: string, now: number): Promise<CiInvestigationOutcome> {
        const projectKey = `${source}:${event.repository}`;
        const enabled = (await this.settings.getValue<boolean>('ci.investigateFailures', projectKey).catch(() => false)) === true;
        const configured = Number(await this.settings.getValue<number>('ci.maxInvestigationsPerDay', projectKey).catch(() => DEFAULT_MAX_PER_DAY));
        const maxPerDay = Math.min(20, Math.max(1, Number.isFinite(configured) ? Math.trunc(configured) : DEFAULT_MAX_PER_DAY));

        const label = event.name?.trim() || `run ${event.runId ?? event.headSha.slice(0, 12)}`;
        const attempt = event.runAttempt && event.runAttempt > 0 ? event.runAttempt : 1;
        const workflowTitle = `Investigate workflow run: ${label}`;
        const title = `${workflowTitle}${attempt > 1 ? ` (attempt ${attempt})` : ''}`.slice(0, 300);
        // Only read the cap when an investigation could actually start: off means every failure is skipped anyway.
        const existing = enabled ? await this.jobsRepository.listAutomaticInvestigations(event.repository, new Date(now - DAY_MS)) : [];
        // A newer attempt of the same workflow waits for the one already queued or running, not the other way round.
        const active = existing.some(
            (job) =>
                (job.issueTitle === workflowTitle || job.issueTitle?.startsWith(`${workflowTitle} (attempt `)) &&
                (job.state === 'QUEUED' || (ACTIVE_STATES as readonly string[]).includes(job.state)),
        );

        const decision = decideInvestigation({
            branch: event.branch,
            defaultBranch: event.defaultBranch,
            conclusion: event.conclusion,
            enabled,
            active,
            today: existing.length,
            maxPerDay,
        });
        if (decision.action === 'skip') {
            const where = `${label}${attempt > 1 ? ` (attempt ${attempt})` : ''}${event.url ? ` — ${event.url}` : ''}`;
            // Only the guardrails are "skipped"; a success or a branch nobody watches is simply not applicable.
            const prefix = decision.code === 'not_failure' || decision.code === 'agent_branch' || decision.code === 'not_default_branch' ? 'CI investigation not applicable' : 'CI investigation skipped';
            return { reason: `${prefix} for ${where}: ${decision.reason}` };
        }

        const runKey = event.runId ?? event.headSha;
        const { job, created } = await this.jobs.createJob({
            repositoryFullName: event.repository,
            sourcePlugin: source,
            sourceScope: event.repository,
            codePlugin: source,
            issueNumber: 0,
            issueTitle: title,
            issueUrl: event.url,
            baseRef: event.branch,
            prompt: renderInvestigationPrompt({
                name: label,
                attempt,
                conclusion: event.conclusion,
                branch: event.branch,
                headSha: event.headSha,
                runUrl: event.url,
            }),
            trigger: 'manual',
            // `ci` marks the job as automatic, which is what the daily cap counts.
            triggerActor: 'ci',
            role: 'investigator',
            targetType: 'task',
            target: {
                type: 'task',
                workflowRun: { id: runKey, name: label, attempt, url: event.url, branch: event.branch, headSha: event.headSha, conclusion: event.conclusion },
            },
            // One investigation per repository, run and attempt, however many deliveries race for it.
            idempotencyKey: `ci_investigate:${event.repository}:${runKey}:${attempt}`,
        });
        return { jobId: job.id, created };
    }
}
