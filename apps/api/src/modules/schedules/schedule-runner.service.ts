import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { AgentScheduleRow } from '@/config/drizzle/schema';
import { AgentJobsRepository } from '@/modules/agent-jobs/repositories/agent-jobs.repository';
import { ReviewsService, type ReviewRequest } from '@/modules/agent-jobs/services/reviews.service';
import { AgentSchedulesRepository, type ScheduleOutcome } from './schedules.repository';
import { nextRuns } from './utils/cron';

export const SCHEDULE_TICK_MS = 30_000;
const DUE_BATCH = 20;
const TERMINAL_STATES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'CLEANING_UP']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The one call a schedule makes on playbooks (declared here so there is no compile or import cycle with that module). */
interface PlaybookRunner {
    run(input: { playbookId: string; variables: Record<string, string>; actor: string }): Promise<unknown>;
}

/** The next time a schedule is due after `after` (null when it never runs again or the cron is invalid). */
export function nextDue(row: Pick<AgentScheduleRow, 'cron' | 'timezone'>, after: Date): Date | null {
    return nextRuns(row.cron, row.timezone, after, 1)[0] ?? null;
}

/**
 * Starts schedules when they are due. A tick every 30 seconds finds the due rows and CLAIMS each with a compare-and-set on
 * `next_run_at`; only the replica that wins the claim runs it, so a slot never runs twice. Time missed while the API was down runs
 * once: the next slot is always computed from now, never replayed.
 */
@Injectable()
export class ScheduleRunnerService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(ScheduleRunnerService.name);
    private timer?: ReturnType<typeof setInterval>;
    private ticking = false;
    /** Overridable clock (tests). */
    now: () => Date = () => new Date();

    constructor(
        private readonly repository: AgentSchedulesRepository,
        private readonly reviews: ReviewsService,
        private readonly jobs: AgentJobsRepository,
        private readonly moduleRef: ModuleRef,
    ) {}

    onModuleInit(): void {
        void this.fillMissing().catch((error) => this.logger.warn(`Could not compute next runs: ${sanitizeError(error)}`));
        this.timer = setInterval(() => void this.tick(), SCHEDULE_TICK_MS);
        this.timer.unref?.();
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    /** Gives every enabled schedule without a next run one. */
    async fillMissing(): Promise<void> {
        const now = this.now();
        for (const row of await this.repository.listMissingNext()) await this.repository.update(row.id, { nextRunAt: nextDue(row, now) });
    }

    async tick(): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            const now = this.now();
            for (const row of await this.repository.listDue(now, DUE_BATCH)) {
                try {
                    await this.fire(row, now);
                } catch (error) {
                    this.logger.error(`Schedule ${row.id} failed: ${sanitizeError(error)}`);
                }
            }
        } catch (error) {
            this.logger.error(`Schedule tick failed: ${sanitizeError(error)}`);
        } finally {
            this.ticking = false;
        }
    }

    private async fire(row: AgentScheduleRow, now: Date): Promise<void> {
        if (!row.nextRunAt) return;
        const next = nextDue(row, now);
        const claimed = await this.repository.claim(row.id, row.nextRunAt, next);
        if (!claimed) return; // another replica has it
        await this.execute(claimed, true);
    }

    /** Runs a schedule immediately. Does not move `next_run_at`, and ignores the overlap policy: a person asked for it. */
    async runNow(row: AgentScheduleRow): Promise<ScheduleOutcome> {
        return await this.execute(row, false);
    }

    private async execute(row: AgentScheduleRow, checkOverlap: boolean): Promise<ScheduleOutcome> {
        const at = this.now();
        let outcome: ScheduleOutcome;
        try {
            outcome = await this.start(row, at, checkOverlap);
        } catch (error) {
            outcome = { at, status: 'failed', jobId: null, message: sanitizeError(error) };
        }
        try {
            await this.repository.recordRun(row.id, outcome);
        } catch (error) {
            this.logger.error(`Could not record a run of schedule ${row.id}: ${sanitizeError(error)}`);
        }
        return outcome;
    }

    private async start(row: AgentScheduleRow, at: Date, checkOverlap: boolean): Promise<ScheduleOutcome> {
        if (checkOverlap && row.overlap === 'skip' && row.lastJobId) {
            const previous = await this.jobs.findById(row.lastJobId);
            if (previous && !TERMINAL_STATES.has(previous.state)) return { at, status: 'skipped', jobId: null, message: `The previous run is still ${previous.state.toLowerCase().replace(/_/g, ' ')}` };
        }
        const actor = `schedule:${row.name}`;

        if (row.playbookId) {
            const playbooks = this.playbooks();
            if (!playbooks) return { at, status: 'failed', jobId: null, message: 'playbooks are not available' };
            const result = (await playbooks.run({ playbookId: row.playbookId, variables: row.variables ?? {}, actor })) as { jobId?: unknown; job?: { id?: unknown } } | null | undefined;
            const id = result?.jobId ?? result?.job?.id;
            return { at, status: 'started', jobId: typeof id === 'string' && UUID.test(id) ? id : null, message: 'Playbook started' };
        }

        const [platform, scope] = splitScope(row.scope);
        const request: ReviewRequest = {
            ...(platform ? { platform } : {}),
            ...(scope ? { scope } : {}),
            ...(row.repository ? { repository: row.repository } : {}),
            target: row.target as ReviewRequest['target'],
            mode: row.mode as ReviewRequest['mode'],
            ...(row.instruction ? { instruction: row.instruction } : {}),
            ...(row.environment ? { environment: row.environment } : {}),
        };
        const { job, created } = await this.reviews.request(request, actor);
        return { at, status: 'started', jobId: job.id, message: created ? 'Job started' : 'An identical job was already started' };
    }

    /** `PlaybooksService`, when that module is part of this build; found lazily so there is no import between the modules. */
    playbooks(): PlaybookRunner | null {
        try {
            const container = (this.moduleRef as unknown as { container?: { getModules?: () => Map<string, { providers?: Map<unknown, { name?: unknown; instance?: unknown }> }> } }).container;
            for (const module of container?.getModules?.().values() ?? []) {
                for (const wrapper of module.providers?.values() ?? []) {
                    const instance = wrapper.instance as Partial<PlaybookRunner> | undefined;
                    if (wrapper.name === 'PlaybooksService' && instance && typeof instance.run === 'function') return instance as PlaybookRunner;
                }
            }
        } catch {
            // not available
        }
        return null;
    }
}

/** `<platform>:<scope>` into its two halves (the scope may itself contain a colon). */
export function splitScope(scope: string | null): [string | undefined, string | undefined] {
    const value = scope?.trim();
    if (!value) return [undefined, undefined];
    const colon = value.indexOf(':');
    if (colon <= 0) return [undefined, value];
    return [value.slice(0, colon), value.slice(colon + 1)];
}
