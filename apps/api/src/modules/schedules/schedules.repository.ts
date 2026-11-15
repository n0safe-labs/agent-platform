import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentScheduleRuns, agentSchedules, type AgentScheduleRow, type AgentScheduleRunRow, type NewAgentScheduleRow } from '@/config/drizzle/schema';

export interface ScheduleOutcome {
    at: Date;
    status: 'started' | 'skipped' | 'failed';
    jobId: string | null;
    message: string;
}

@Injectable()
export class AgentSchedulesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<AgentScheduleRow[]> {
        return await this.db.select().from(agentSchedules).orderBy(desc(agentSchedules.createdAt));
    }

    async get(id: string): Promise<AgentScheduleRow | null> {
        const [row] = await this.db.select().from(agentSchedules).where(eq(agentSchedules.id, id)).limit(1);
        return row ?? null;
    }

    async insert(values: NewAgentScheduleRow): Promise<AgentScheduleRow> {
        const [row] = await this.db.insert(agentSchedules).values(values).returning();
        return row;
    }

    async update(id: string, patch: Partial<NewAgentScheduleRow>): Promise<AgentScheduleRow | null> {
        const [row] = await this.db
            .update(agentSchedules)
            .set({ ...patch, updatedAt: new Date() })
            .where(eq(agentSchedules.id, id))
            .returning();
        return row ?? null;
    }

    async remove(id: string): Promise<boolean> {
        await this.db.delete(agentScheduleRuns).where(eq(agentScheduleRuns.scheduleId, id));
        const rows = await this.db.delete(agentSchedules).where(eq(agentSchedules.id, id)).returning({ id: agentSchedules.id });
        return rows.length > 0;
    }

    /** Enabled schedules whose time has come. */
    async listDue(now: Date, limit: number): Promise<AgentScheduleRow[]> {
        return await this.db
            .select()
            .from(agentSchedules)
            .where(and(eq(agentSchedules.enabled, true), isNotNull(agentSchedules.nextRunAt), lte(agentSchedules.nextRunAt, now)))
            .orderBy(agentSchedules.nextRunAt)
            .limit(limit);
    }

    /** Enabled schedules that have no next run yet (created before the scheduler, or just re-enabled). */
    async listMissingNext(): Promise<AgentScheduleRow[]> {
        return await this.db.select().from(agentSchedules).where(and(eq(agentSchedules.enabled, true), isNull(agentSchedules.nextRunAt)));
    }

    /**
     * Compare-and-set: moves `next_run_at` from the value the caller read to the new one. Exactly one caller wins a due slot, so
     * two API replicas never both run it. Returns the row when this caller won, null otherwise.
     */
    async claim(id: string, expected: Date, next: Date | null): Promise<AgentScheduleRow | null> {
        const [row] = await this.db
            .update(agentSchedules)
            .set({ nextRunAt: next })
            .where(and(eq(agentSchedules.id, id), eq(agentSchedules.nextRunAt, expected)))
            .returning();
        return row ?? null;
    }

    async recordRun(scheduleId: string, outcome: ScheduleOutcome): Promise<void> {
        await this.db.insert(agentScheduleRuns).values({ scheduleId, jobId: outcome.jobId, at: outcome.at, status: outcome.status, message: outcome.message.slice(0, 1000) });
        await this.db
            .update(agentSchedules)
            .set({
                lastRunAt: outcome.at,
                lastStatus: outcome.status,
                ...(outcome.jobId ? { lastJobId: outcome.jobId } : {}),
                ...(outcome.status === 'started' ? { runCount: sql`${agentSchedules.runCount} + 1` } : {}),
            })
            .where(eq(agentSchedules.id, scheduleId));
    }

    async runs(scheduleId: string, limit: number): Promise<AgentScheduleRunRow[]> {
        return await this.db.select().from(agentScheduleRuns).where(eq(agentScheduleRuns.scheduleId, scheduleId)).orderBy(desc(agentScheduleRuns.at)).limit(limit);
    }
}
