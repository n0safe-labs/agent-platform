import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { ScheduleInput } from '@agent-platform/api-contracts';
import type { AgentScheduleRow, AgentScheduleRunRow, NewAgentScheduleRow } from '@/config/drizzle/schema';
import { ScheduleRunnerService, nextDue } from './schedule-runner.service';
import { AgentSchedulesRepository } from './schedules.repository';
import { describeCron, nextRuns, validateCron } from './utils/cron';

export const scheduleView = (row: AgentScheduleRow) => ({
    id: row.id,
    name: row.name,
    scope: row.scope,
    repository: row.repository,
    cron: row.cron,
    cronText: describeCron(row.cron),
    timezone: row.timezone,
    mode: row.mode as 'review' | 'test' | 'investigate',
    target: row.target as never,
    instruction: row.instruction,
    environment: row.environment,
    playbookId: row.playbookId,
    variables: row.variables ?? {},
    enabled: row.enabled,
    overlap: (row.overlap === 'allow' ? 'allow' : 'skip') as 'skip' | 'allow',
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastJobId: row.lastJobId,
    lastStatus: (['started', 'skipped', 'failed'].includes(row.lastStatus ?? '') ? row.lastStatus : null) as 'started' | 'skipped' | 'failed' | null,
    runCount: row.runCount,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
});

export const scheduleRunView = (row: AgentScheduleRunRow) => ({
    id: row.id,
    scheduleId: row.scheduleId,
    jobId: row.jobId,
    at: row.at.toISOString(),
    status: row.status as 'started' | 'skipped' | 'failed',
    message: row.message,
});

/** `<name> copy`, kept within the 120-character name limit. */
export function copyName(name: string): string {
    const suffix = ' copy';
    return `${name.trim().slice(0, 120 - suffix.length).trimEnd()}${suffix}`;
}

export function previewCron(cron: string, timezone: string, now = new Date()) {
    const check = validateCron(cron, timezone);
    return {
        valid: check.valid,
        error: check.error,
        description: describeCron(cron),
        next: check.valid ? nextRuns(cron, timezone, now, 5).map((date) => date.toISOString()) : [],
    };
}

@Injectable()
export class SchedulesService {
    constructor(
        private readonly repository: AgentSchedulesRepository,
        private readonly runner: ScheduleRunnerService,
    ) {}

    async list() {
        return (await this.repository.list()).map(scheduleView);
    }

    private async must(id: string): Promise<AgentScheduleRow> {
        const row = await this.repository.get(id);
        if (!row) throw new NotFoundException('Schedule not found');
        return row;
    }

    private assertSchedule(cron: string, timezone: string): void {
        const check = validateCron(cron, timezone);
        if (!check.valid) throw new BadRequestException(check.error);
    }

    async create(input: ScheduleInput, actor: string) {
        this.assertSchedule(input.cron, input.timezone);
        if (!input.playbookId && !input.scope?.trim() && !input.repository?.trim()) throw new BadRequestException('Give a project or a repository to run in');
        const row = await this.repository.insert({
            name: input.name,
            scope: input.scope?.trim() || null,
            repository: input.repository?.trim() || null,
            cron: input.cron.trim(),
            timezone: input.timezone,
            mode: input.mode,
            target: input.target as Record<string, unknown>,
            instruction: input.instruction?.trim() || null,
            environment: input.environment?.trim() || null,
            playbookId: input.playbookId ?? null,
            variables: input.variables,
            enabled: input.enabled,
            overlap: input.overlap,
            nextRunAt: input.enabled ? nextDue({ cron: input.cron, timezone: input.timezone }, new Date()) : null,
            createdBy: actor,
        });
        return scheduleView(row);
    }

    async duplicate(id: string, actor: string) {
        const current = await this.must(id);
        const row = await this.repository.insert({
            name: copyName(current.name),
            scope: current.scope,
            repository: current.repository,
            cron: current.cron,
            timezone: current.timezone,
            mode: current.mode,
            target: current.target as Record<string, unknown>,
            instruction: current.instruction,
            environment: current.environment,
            playbookId: current.playbookId,
            variables: current.variables ?? {},
            enabled: false,
            overlap: current.overlap,
            nextRunAt: null,
            createdBy: actor,
        });
        return scheduleView(row);
    }

    async update(id: string, patch: Partial<ScheduleInput>) {
        const current = await this.must(id);
        const cron = patch.cron?.trim() ?? current.cron;
        const timezone = patch.timezone ?? current.timezone;
        const enabled = patch.enabled ?? current.enabled;
        const timingChanged = cron !== current.cron || timezone !== current.timezone;
        if (timingChanged) this.assertSchedule(cron, timezone);

        const set: Partial<NewAgentScheduleRow> = { cron, timezone, enabled };
        if (patch.name !== undefined) set.name = patch.name;
        if (patch.scope !== undefined) set.scope = patch.scope?.trim() || null;
        if (patch.repository !== undefined) set.repository = patch.repository?.trim() || null;
        if (patch.mode !== undefined) set.mode = patch.mode;
        if (patch.target !== undefined) set.target = patch.target as Record<string, unknown>;
        if (patch.instruction !== undefined) set.instruction = patch.instruction?.trim() || null;
        if (patch.environment !== undefined) set.environment = patch.environment?.trim() || null;
        if (patch.playbookId !== undefined) set.playbookId = patch.playbookId ?? null;
        if (patch.variables !== undefined) set.variables = patch.variables;
        if (patch.overlap !== undefined) set.overlap = patch.overlap;
        if (!enabled) set.nextRunAt = null;
        else if (timingChanged || !current.enabled || !current.nextRunAt) set.nextRunAt = nextDue({ cron, timezone }, new Date());

        const row = await this.repository.update(id, set);
        if (!row) throw new NotFoundException('Schedule not found');
        return scheduleView(row);
    }

    async remove(id: string): Promise<boolean> {
        return await this.repository.remove(id);
    }

    async runNow(id: string) {
        const outcome = await this.runner.runNow(await this.must(id));
        return { status: outcome.status, jobId: outcome.jobId, message: outcome.message };
    }

    async runs(scheduleId: string, limit: number) {
        await this.must(scheduleId);
        return (await this.repository.runs(scheduleId, limit)).map(scheduleRunView);
    }

    preview(cron: string, timezone: string) {
        return previewCron(cron, timezone);
    }
}
