import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentJobsRepository } from '@/modules/agent-jobs/repositories/agent-jobs.repository';
import { AutomationsService } from './automations.service';
import { jobAutomationEvent } from './utils/automation-rules';
import { nextRuns } from '@/modules/schedules/utils/cron';

export const AUTOMATION_TICK_MS = 60_000;
/** Finished jobs older than this are not replayed when the runner starts or restarts. */
export const JOB_CATCH_UP_MS = 20 * 60_000;
const JOB_SCAN_LIMIT = 25;

/**
 * Feeds the automations engine: terminal jobs are found by scanning recent ones (no job-state hook to miss), and schedule
 * triggers compute their next slot from the last recorded run. Dedupe in the engine makes a repeated scan harmless.
 */
@Injectable()
export class AutomationsRunner implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(AutomationsRunner.name);
    private timer?: ReturnType<typeof setInterval>;
    private ticking = false;
    /** Overridable clock (tests). */
    now: () => Date = () => new Date();

    constructor(
        private readonly automations: AutomationsService,
        private readonly jobs: AgentJobsRepository,
    ) {}

    onModuleInit(): void {
        this.timer = setInterval(() => void this.tick(), AUTOMATION_TICK_MS);
        this.timer.unref?.();
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    async tick(at = this.now()): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            const definitions = await this.automations.definitions();
            const triggers = new Set(definitions.filter((entry) => entry.config.enabled).map((entry) => entry.config.trigger));
            await this.scanJobs(triggers, at);
            await this.fireSchedules(definitions, at);
        } catch (error) {
            this.logger.error(`Automation tick failed: ${sanitizeError(error)}`);
        } finally {
            this.ticking = false;
        }
    }

    private async scanJobs(triggers: Set<string>, at: Date): Promise<void> {
        // ponytail: each job is ingested on its own, so the engine re-reads its definitions and runs per job. Batch the event
        // list when a busy installation makes those reads measurable.
        const states: Array<'SUCCEEDED' | 'FAILED' | 'TIMED_OUT'> = [];
        if (triggers.has('job.succeeded')) states.push('SUCCEEDED');
        if (triggers.has('job.failed')) states.push('FAILED', 'TIMED_OUT');
        if (!states.length) return;
        const since = at.getTime() - JOB_CATCH_UP_MS;
        for (const state of states) {
            const { jobs } = await this.jobs.list({ state, sortBy: 'finishedAt', sortOrder: 'desc', limit: JOB_SCAN_LIMIT });
            for (const job of jobs) {
                if (!job.finishedAt || job.finishedAt.getTime() < since) continue;
                await this.automations.ingest(jobAutomationEvent(job), at);
            }
        }
    }

    private async fireSchedules(definitions: Awaited<ReturnType<AutomationsService['definitions']>>, at: Date): Promise<void> {
        const scheduled = definitions.filter((entry) => entry.config.trigger === 'schedule' && entry.config.schedule && entry.config.enabled);
        if (!scheduled.length) return;
        const history = await this.automations.runHistory();
        for (const entry of scheduled) {
            const schedule = entry.config.schedule;
            if (!schedule) continue;
            const last = history.find((run) => run.automationId === entry.document.key && !run.dryRun);
            const after = last ? new Date(last.at) : new Date(entry.document.createdAt);
            const [slot] = nextRuns(schedule.cron, schedule.timezone, after, 1);
            if (!slot || slot.getTime() > at.getTime()) continue;
            await this.automations.ingest(
                {
                    trigger: 'schedule',
                    subject: {
                        kind: 'schedule',
                        id: `${entry.document.key}:schedule`,
                        revision: slot.toISOString(),
                        project: entry.config.filters.project,
                        repository: entry.config.filters.repository,
                        role: null,
                        labels: [],
                        conclusion: null,
                        url: null,
                        title: entry.config.name,
                    },
                },
                at,
            );
        }
    }
}
