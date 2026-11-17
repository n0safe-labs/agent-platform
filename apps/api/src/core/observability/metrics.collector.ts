import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { agentJobCosts, agentJobEvents, agentJobs, agentSchedules } from '@/config/drizzle/schema';
import { EnvService } from '@/config/env/env.module';
import { DatabaseService } from '@/core/database/database.service';
import { WORKER_RUNTIME, type WorkerRuntime } from '@/core/agent-runtime/worker/worker-runtime.interface';
import { TERMINAL_STATES } from '@/modules/agent-jobs/interfaces/agent-job-state';
import { normalizeSnapshot, renderMetrics, type MetricsSnapshot, type RawMetricsSnapshot } from './metrics';

/** A scrape must not hammer the container engine; the probe is cheap but not free. */
const RUNTIME_PROBE_TTL_MS = 10_000;

const total = sql<number>`count(*)::int`;

/**
 * Reads the durable state (Postgres) plus one runtime health probe and renders Prometheus text.
 *
 * A failed query throws: the scrape fails and the alert fires, instead of exporting zeros that
 * look like a healthy idle platform.
 */
@Injectable()
export class MetricsCollector {
    private readonly bootAt = new Date(Date.now() - process.uptime() * 1000);
    private probed?: { at: number; up: boolean };

    constructor(
        private readonly database: DatabaseService,
        private readonly env: EnvService,
        @Inject(WORKER_RUNTIME) private readonly runtime: WorkerRuntime,
    ) {}

    async snapshot(): Promise<MetricsSnapshot> {
        const db = this.database.db;
        const now = new Date();

        const [jobsByState, queued, finished, events, costs, schedules, runtimeUp] = await Promise.all([
            db.select({ state: agentJobs.state, total }).from(agentJobs).groupBy(agentJobs.state),
            db
                .select({ total, oldest: sql<Date | null>`min(${agentJobs.createdAt})` })
                .from(agentJobs)
                .where(and(eq(agentJobs.state, 'QUEUED'), eq(agentJobs.paused, false))),
            db
                .select({ state: agentJobs.state, total })
                .from(agentJobs)
                .where(and(gte(agentJobs.finishedAt, this.bootAt), inArray(agentJobs.state, [...TERMINAL_STATES])))
                .groupBy(agentJobs.state),
            db
                .select({ type: agentJobEvents.type, total })
                .from(agentJobEvents)
                .where(and(gte(agentJobEvents.createdAt, this.bootAt), inArray(agentJobEvents.type, ['tool.started', 'turn.completed'])))
                .groupBy(agentJobEvents.type),
            db
                .select({
                    usd: sql<number | null>`sum(${agentJobCosts.costUsd}) filter (where ${agentJobCosts.priced})::float8`,
                    input: sql<number>`coalesce(sum(${agentJobCosts.inputTokens}), 0)::float8`,
                    output: sql<number>`coalesce(sum(${agentJobCosts.outputTokens}), 0)::float8`,
                    cached: sql<number>`coalesce(sum(${agentJobCosts.cachedTokens}), 0)::float8`,
                })
                .from(agentJobCosts),
            db
                .select({
                    enabled: sql<number>`count(*) filter (where ${agentSchedules.enabled})::int`,
                    due: sql<number>`count(*) filter (where ${agentSchedules.enabled} and ${agentSchedules.nextRunAt} <= now())::int`,
                })
                .from(agentSchedules),
            this.runtimeUp(),
        ]);

        const raw: RawMetricsSnapshot = {
            now,
            uptimeSeconds: process.uptime(),
            jobsByState,
            queued: { total: queued[0]?.total ?? 0, oldestCreatedAt: queued[0]?.oldest ?? null },
            finished,
            events,
            costs: costs[0] ?? { usd: null, input: 0, output: 0, cached: 0 },
            schedules: schedules[0] ?? { enabled: 0, due: 0 },
            schedulerEnabled: this.env.get('AGENT_ENABLED'),
            runtime: { name: this.runtime.name, up: runtimeUp },
        };
        return normalizeSnapshot(raw);
    }

    async render(): Promise<string> {
        return renderMetrics(await this.snapshot());
    }

    private async runtimeUp(): Promise<boolean> {
        if (this.probed && Date.now() - this.probed.at < RUNTIME_PROBE_TTL_MS) return this.probed.up;
        let up = false;
        try {
            up = (await this.runtime.healthCheck()).ok;
        } catch {
            up = false; // an unreachable engine is exactly what the gauge reports
        }
        this.probed = { at: Date.now(), up };
        return up;
    }
}
