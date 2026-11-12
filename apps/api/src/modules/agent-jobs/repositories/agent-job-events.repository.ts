import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, max } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentJobEvents } from '@/config/drizzle/schema';

export type AgentJobEvent = typeof agentJobEvents.$inferSelect;

export type AgentJobEventLevel = 'debug' | 'info' | 'warn' | 'error';

@Injectable()
export class AgentJobEventsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /**
     * Append an event with a per-job monotonic sequence. The unique (job_id, seq)
     * index guarantees ordering even under concurrent writers; a lost race is
     * retried with a fresh sequence.
     */
    async append(
        jobId: string,
        input: {
            type: string;
            level?: AgentJobEventLevel;
            message?: string | null;
            payload?: Record<string, unknown> | null;
        },
    ): Promise<AgentJobEvent> {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const seq = await this.nextSeq(jobId);
            const rows = await this.db
                .insert(agentJobEvents)
                .values({
                    jobId,
                    seq,
                    type: input.type,
                    level: input.level ?? 'info',
                    message: input.message ?? null,
                    payload: input.payload ?? null,
                })
                .onConflictDoNothing({ target: [agentJobEvents.jobId, agentJobEvents.seq] })
                .returning();
            if (rows[0]) return rows[0];
        }
        throw new Error(`Failed to append agent job event for ${jobId} after retries`);
    }

    async list(jobId: string, afterSeq = 0, limit = 200, tail = false): Promise<AgentJobEvent[]> {
        // A cursor always pages forward (the live stream repairs from it). Without one, `tail` reads the newest
        // events instead: a long job otherwise returns its first page forever and the transcript freezes.
        if (tail && afterSeq === 0) {
            const rows = await this.db
                .select()
                .from(agentJobEvents)
                .where(eq(agentJobEvents.jobId, jobId))
                .orderBy(desc(agentJobEvents.seq))
                .limit(limit);
            return rows.reverse();
        }
        return await this.db
            .select()
            .from(agentJobEvents)
            .where(and(eq(agentJobEvents.jobId, jobId), gt(agentJobEvents.seq, afterSeq)))
            .orderBy(asc(agentJobEvents.seq))
            .limit(limit);
    }

    async lastSeq(jobId: string): Promise<number> {
        const rows = await this.db
            .select({ max: count() })
            .from(agentJobEvents)
            .where(eq(agentJobEvents.jobId, jobId));
        return Number(rows[0]?.max ?? 0);
    }

    private async nextSeq(jobId: string): Promise<number> {
        const rows = await this.db
            .select({ last: max(agentJobEvents.seq) })
            .from(agentJobEvents)
            .where(eq(agentJobEvents.jobId, jobId));
        return (rows[0]?.last ?? 0) + 1;
    }
}
