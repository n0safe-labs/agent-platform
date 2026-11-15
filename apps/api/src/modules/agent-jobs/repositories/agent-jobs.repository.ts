import { Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentJobs } from '@/config/drizzle/schema';
import { WORKER_STATES, type AgentJobState } from '../interfaces/agent-job-state';
import type { NewAgentJob } from '@/config/drizzle/schema';

export type AgentJob = typeof agentJobs.$inferSelect;

/** Everything the scheduler and the dashboard need in one read: totals plus per-dimension concurrency. */
export interface SchedulingCounts {
    active: number;
    queued: number;
    byProject: { project: string; active: number; queued: number }[];
    activeByUser: Record<string, number>;
    activeByModel: Record<string, number>;
}

export interface AgentJobListParams {
    repositoryFullName?: string;
    issueNumber?: number;
    query?: string;
    conversationId?: string;
    state?: AgentJobState;
    trigger?: string;
    limit?: number;
    offset?: number;
    sortBy?: 'createdAt' | 'updatedAt' | 'startedAt' | 'finishedAt';
    sortOrder?: 'asc' | 'desc';
}

@Injectable()
export class AgentJobsRepository {
    private readonly logger = new Logger(AgentJobsRepository.name);

    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /**
     * Insert a job, deduplicating on the idempotency key. A repeated webhook
     * delivery or retried client request returns the existing job untouched.
     */
    async createIfAbsent(data: NewAgentJob): Promise<{ job: AgentJob; created: boolean }> {
        const [inserted] = await this.db
            .insert(agentJobs)
            .values(data)
            .onConflictDoNothing({ target: agentJobs.idempotencyKey })
            .returning();

        if (inserted) {
            this.logger.log(
                `Created agent job ${inserted.id} (${inserted.repositoryFullName}#${inserted.issueNumber})`,
            );
            return { job: inserted, created: true };
        }

        const existing = await this.findByIdempotencyKey(data.idempotencyKey);
        if (!existing) {
            throw new Error(`Idempotent insert for ${data.idempotencyKey} found no existing row`);
        }
        return { job: existing, created: false };
    }

    async findById(id: string): Promise<AgentJob | null> {
        const [job] = await this.db.select().from(agentJobs).where(eq(agentJobs.id, id));
        return job ?? null;
    }

    async findByIdempotencyKey(idempotencyKey: string): Promise<AgentJob | null> {
        const [job] = await this.db
            .select()
            .from(agentJobs)
            .where(eq(agentJobs.idempotencyKey, idempotencyKey));
        return job ?? null;
    }

    async list(params: AgentJobListParams): Promise<{ jobs: AgentJob[]; total: number }> {
        const {
            repositoryFullName,
            issueNumber,
            query,
            conversationId,
            state,
            trigger,
            limit = 20,
            offset = 0,
            sortBy = 'createdAt',
            sortOrder = 'desc',
        } = params;

        const conditions: SQL[] = [];
        if (repositoryFullName) conditions.push(eq(agentJobs.repositoryFullName, repositoryFullName));
        if (issueNumber) conditions.push(eq(agentJobs.issueNumber, issueNumber));
        if (conversationId) conditions.push(eq(agentJobs.originConversationId, conversationId));
        if (query) {
            const escaped = query.replace(/[\\%_]/g, (character) => `\\${character}`);
            const like = `%${escaped}%`;
            conditions.push(
                or(
                    ilike(agentJobs.issueTitle, like),
                    ilike(agentJobs.repositoryFullName, like),
                    ilike(agentJobs.sourceScope, like),
                    sql`${agentJobs.issueNumber}::text ilike ${like}`,
                )!,
            );
        }
        if (state) conditions.push(eq(agentJobs.state, state));
        if (trigger) conditions.push(eq(agentJobs.trigger, trigger as never));

        const where = conditions.length ? and(...conditions) : undefined;
        const column =
            sortBy === 'updatedAt'
                ? agentJobs.updatedAt
                : sortBy === 'startedAt'
                  ? agentJobs.startedAt
                  : sortBy === 'finishedAt'
                    ? agentJobs.finishedAt
                    : agentJobs.createdAt;
        const order = sortOrder === 'asc' ? asc(column) : desc(column);

        const rows = await (where
            ? this.db.select().from(agentJobs).where(where).orderBy(order).limit(limit).offset(offset)
            : this.db.select().from(agentJobs).orderBy(order).limit(limit).offset(offset));

        const countRows = await (where
            ? this.db.select({ count: count() }).from(agentJobs).where(where)
            : this.db.select({ count: count() }).from(agentJobs));

        return { jobs: rows, total: Number(countRows[0]?.count ?? 0) };
    }

    /**
     * Compare-and-set transition. Only succeeds when the job is still in one of
     * the expected states, which makes concurrent schedulers safe.
     */
    async transition(
        id: string,
        from: readonly AgentJobState[],
        to: AgentJobState,
        patch: Partial<NewAgentJob> = {},
    ): Promise<AgentJob | null> {
        const [updated] = await this.db
            .update(agentJobs)
            .set({ ...patch, state: to, updatedAt: new Date() })
            .where(and(eq(agentJobs.id, id), inArray(agentJobs.state, [...from])))
            .returning();
        return updated ?? null;
    }

    async patch(id: string, values: Partial<NewAgentJob>): Promise<AgentJob | null> {
        const [updated] = await this.db
            .update(agentJobs)
            .set({ ...values, updatedAt: new Date() })
            .where(eq(agentJobs.id, id))
            .returning();
        return updated ?? null;
    }

    /** Jobs created for a work scope since `since` (the rolling limits); retries do not count again. */
    async countCreatedSince(sourcePlugin: string, scope: string, since: Date): Promise<number> {
        const [row] = await this.db
            .select({ value: count() })
            .from(agentJobs)
            .where(
                and(
                    eq(agentJobs.sourcePlugin, sourcePlugin),
                    // Legacy rows have no explicit scope: it was the repository.
                    or(eq(agentJobs.sourceScope, scope), and(isNull(agentJobs.sourceScope), eq(agentJobs.repositoryFullName, scope))),
                    gte(agentJobs.createdAt, since),
                ),
            );
        return Number(row?.value ?? 0);
    }

    /**
     * Automatic CI investigations for one repository since `since`, newest first. They are marked by the actor the
     * trigger writes (`ci`), so a person's manual investigator job never counts against the cap.
     */
    async listAutomaticInvestigations(repositoryFullName: string, since: Date): Promise<AgentJob[]> {
        return await this.db
            .select()
            .from(agentJobs)
            .where(
                and(
                    eq(agentJobs.repositoryFullName, repositoryFullName),
                    eq(agentJobs.role, 'investigator'),
                    eq(agentJobs.trigger, 'manual'),
                    eq(agentJobs.triggerActor, 'ci'),
                    gte(agentJobs.createdAt, since),
                ),
            )
            .orderBy(desc(agentJobs.createdAt))
            .limit(200);
    }

    /** The newest job for one work item of a platform scope (any state), or null. */
    async latestForItem(sourcePlugin: string, scope: string, issueNumber: number): Promise<AgentJob | null> {
        const [row] = await this.db
            .select()
            .from(agentJobs)
            .where(
                and(
                    eq(agentJobs.sourcePlugin, sourcePlugin),
                    or(eq(agentJobs.sourceScope, scope), and(isNull(agentJobs.sourceScope), eq(agentJobs.repositoryFullName, scope))),
                    eq(agentJobs.issueNumber, issueNumber),
                ),
            )
            .orderBy(desc(agentJobs.createdAt))
            .limit(1);
        return row ?? null;
    }

    async countActive(): Promise<number> {
        const rows = await this.db
            .select({ count: count() })
            .from(agentJobs)
            .where(inArray(agentJobs.state, [...WORKER_STATES]));
        return Number(rows[0]?.count ?? 0);
    }

    async countActiveByRepository(repositoryFullName: string): Promise<number> {
        const rows = await this.db
            .select({ count: count() })
            .from(agentJobs)
            .where(
                and(
                    eq(agentJobs.repositoryFullName, repositoryFullName),
                    inArray(agentJobs.state, [...WORKER_STATES]),
                ),
            );
        return Number(rows[0]?.count ?? 0);
    }

    /**
     * Queue and concurrency counts grouped the way admission checks them. Queued + worker-holding states only, so a
     * parked or finished job never consumes a quota.
     */
    async schedulingCounts(): Promise<SchedulingCounts> {
        const project = sql<string>`${agentJobs.sourcePlugin} || ':' || coalesce(${agentJobs.sourceScope}, ${agentJobs.repositoryFullName})`;
        const tracked = [...new Set<AgentJobState>([...WORKER_STATES, 'QUEUED'])];
        const projectRows = await this.db
            .select({ project, state: agentJobs.state, count: sql<number>`count(*)::int` })
            .from(agentJobs)
            .where(inArray(agentJobs.state, tracked))
            .groupBy(project, agentJobs.state);
        const byProject = new Map<string, { active: number; queued: number }>();
        let active = 0;
        let queued = 0;
        for (const row of projectRows) {
            const entry = byProject.get(row.project) ?? { active: 0, queued: 0 };
            const value = Number(row.count);
            if (row.state === 'QUEUED') {
                entry.queued += value;
                queued += value;
            } else {
                entry.active += value;
                active += value;
            }
            byProject.set(row.project, entry);
        }

        const grouped = async (column: SQL<string>): Promise<Record<string, number>> => {
            const rows = await this.db
                .select({ key: column, count: sql<number>`count(*)::int` })
                .from(agentJobs)
                .where(inArray(agentJobs.state, [...WORKER_STATES]))
                .groupBy(column);
            const out: Record<string, number> = {};
            for (const row of rows) {
                if (row.key) out[row.key] = Number(row.count);
            }
            return out;
        };

        const [activeByUser, activeByModel] = await Promise.all([
            grouped(sql<string>`coalesce(${agentJobs.triggerActor}, '')`),
            grouped(sql<string>`coalesce(${agentJobs.agentModel}, '')`),
        ]);

        return {
            active,
            queued,
            byProject: [...byProject.entries()]
                .map(([name, counts]) => ({ project: name, ...counts }))
                .sort((a, b) => b.active - a.active || b.queued - a.queued || a.project.localeCompare(b.project)),
            activeByUser,
            activeByModel,
        };
    }

    /** Queued jobs whose backoff window has elapsed: priority DESC, then oldest first. Paused jobs are never claimed. */
    /** Reviews and test runs, newest first. */
    async listReviews(limit = 40): Promise<AgentJob[]> {
        return await this.db.select().from(agentJobs).where(inArray(agentJobs.role, ['code_reviewer', 'issue_triage', 'qa_tester', 'investigator'])).orderBy(desc(agentJobs.createdAt)).limit(limit);
    }

    async listClaimable(limit: number): Promise<AgentJob[]> {
        const now = new Date();
        return await this.db
            .select()
            .from(agentJobs)
            .where(
                and(
                    eq(agentJobs.state, 'QUEUED'),
                    eq(agentJobs.paused, false),
                    or(isNull(agentJobs.nextAttemptAt), lte(agentJobs.nextAttemptAt, now)),
                ),
            )
            .orderBy(desc(agentJobs.priority), asc(agentJobs.createdAt))
            .limit(limit);
    }

    /** Every job currently holding a worker / counting against concurrency. */
    async listActive(): Promise<AgentJob[]> {
        return await this.db
            .select()
            .from(agentJobs)
            .where(inArray(agentJobs.state, [...WORKER_STATES]));
    }

    /** Jobs in any of these states (the orchestrator also wants the queued and the parked ones). */
    async listInStates(states: readonly AgentJobState[], limit = 300): Promise<AgentJob[]> {
        if (!states.length) return [];
        return await this.db.select().from(agentJobs).where(inArray(agentJobs.state, [...states])).orderBy(asc(agentJobs.createdAt)).limit(limit);
    }

    /** Jobs that finished after `since`, newest first (what was done lately in a project). */
    async listFinishedSince(since: Date, limit = 50): Promise<AgentJob[]> {
        return await this.db
            .select()
            .from(agentJobs)
            .where(and(eq(agentJobs.state, 'SUCCEEDED'), gte(agentJobs.finishedAt, since)))
            .orderBy(desc(agentJobs.finishedAt))
            .limit(limit);
    }

    async incrementAttempts(id: string): Promise<number> {
        const job = await this.findById(id);
        const attempts = (job?.attempts ?? 0) + 1;
        await this.patch(id, { attempts });
        return attempts;
    }

    /** How many sub-agent jobs a parent job has spawned. */
    async countChildren(parentJobId: string): Promise<number> {
        const rows = await this.db
            .select({ count: count() })
            .from(agentJobs)
            .where(eq(agentJobs.parentJobId, parentJobId));
        return Number(rows[0]?.count ?? 0);
    }

    /** How many replays were started from this job (the safety cap). */
    async countReplays(sourceJobId: string): Promise<number> {
        const rows = await this.db
            .select({ count: count() })
            .from(agentJobs)
            .where(sql`${agentJobs.policySnapshot}->>'replayedFromJobId' = ${sourceJobId}`);
        return Number(rows[0]?.count ?? 0);
    }

    /** Jobs that published this branch of this repository, newest first. */
    async findByBranch(repositoryFullName: string, branchName: string): Promise<AgentJob[]> {
        return await this.db
            .select()
            .from(agentJobs)
            .where(and(eq(agentJobs.repositoryFullName, repositoryFullName), eq(agentJobs.branchName, branchName)))
            .orderBy(desc(agentJobs.createdAt))
            .limit(20);
    }

    async listChildren(parentJobId: string): Promise<AgentJob[]> {
        return await this.db
            .select()
            .from(agentJobs)
            .where(eq(agentJobs.parentJobId, parentJobId))
            .orderBy(asc(agentJobs.createdAt));
    }
}
