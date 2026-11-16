import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm';
import { agentJobCosts, agentJobEvents, agentJobs, agentTestRuns } from '@/config/drizzle/schema';
import { DatabaseService } from '@/core/database/database.service';
import { buildFailureTaxonomy, type FailureTaxonomy } from './failure-taxonomy';
import { detectFlakyChecks, type CheckOutcome, type CheckStatus, type FlakyCheckReport } from './flaky-checks';
import { buildHarnessReport, buildMetricsRows, metricsCsv, type HarnessJobSample, type HarnessReport } from './harness-report';
import { buildToolMatrix, type ToolMatrixSample, type ToolMatrix } from './tool-matrix';

export const QUALITY_WINDOW_DAYS = { default: 30, min: 1, max: 90 } as const;
export const QUALITY_JOB_LIMIT = 2000;
export const QUALITY_EVENT_LIMIT = 50_000;
export const QUALITY_TEST_RUN_LIMIT = 20_000;

export interface QualityWindow {
    days: number;
    repository: string;
    since: Date;
}

export interface QualityEnvelope<T> {
    days: number;
    repository: string;
    generatedAt: string;
    report: T;
}

/** One place for the quality page's fleet reads: jobs, costs, harness tags, tool spans and test-run checks. */
@Injectable()
export class QualityTelemetryService {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    window(daysRaw?: string, repositoryRaw?: string, now = new Date()): QualityWindow {
        const parsed = Number(daysRaw);
        const days = Number.isFinite(parsed) ? Math.min(QUALITY_WINDOW_DAYS.max, Math.max(QUALITY_WINDOW_DAYS.min, Math.floor(parsed))) : QUALITY_WINDOW_DAYS.default;
        const repository = (repositoryRaw ?? '').trim().slice(0, 200);
        return { days, repository, since: new Date(now.getTime() - days * 24 * 3600 * 1000) };
    }

    async harness(window: QualityWindow): Promise<QualityEnvelope<HarnessReport>> {
        const { samples } = await this.load(window);
        return this.envelope(window, buildHarnessReport(samples));
    }

    async failures(window: QualityWindow): Promise<QualityEnvelope<FailureTaxonomy>> {
        const { samples } = await this.load(window);
        return this.envelope(
            window,
            buildFailureTaxonomy(
                samples
                    .filter((sample) => sample.state === 'FAILED' || sample.state === 'TIMED_OUT')
                    .map((sample) => ({
                        jobId: sample.id,
                        repository: sample.repository,
                        role: sample.role,
                        failureKind: sample.failureKind,
                        failureMessage: sample.failureMessage,
                        createdAt: sample.createdAt,
                        harnessDocument: sample.harnessDocument,
                        harnessVersion: sample.harnessVersion,
                    })),
            ),
        );
    }

    async tools(window: QualityWindow): Promise<QualityEnvelope<ToolMatrix>> {
        const { jobs } = await this.load(window);
        const samples = await this.toolSamples(jobs, window.since);
        return this.envelope(window, buildToolMatrix(samples));
    }

    async metrics(window: QualityWindow): Promise<QualityEnvelope<{ rows: ReturnType<typeof buildMetricsRows>; csv: string }>> {
        const { samples } = await this.load(window);
        const rows = buildMetricsRows(samples);
        return this.envelope(window, { rows, csv: metricsCsv(rows) });
    }

    async flakyChecks(window: QualityWindow): Promise<QualityEnvelope<FlakyCheckReport>> {
        const { jobs } = await this.load(window);
        return this.envelope(window, detectFlakyChecks(await this.checkOutcomes(jobs, window.since)));
    }

    private envelope<T>(window: QualityWindow, report: T): QualityEnvelope<T> {
        return { days: window.days, repository: window.repository, generatedAt: new Date().toISOString(), report };
    }

    /** Jobs in the window (newest first, capped), their costs and the harness tag each one reported. */
    private async load(window: QualityWindow): Promise<{ jobs: JobRow[]; samples: HarnessJobSample[] }> {
        const jobs = (await this.db
            .select({
                id: agentJobs.id,
                repository: agentJobs.repositoryFullName,
                role: agentJobs.role,
                state: agentJobs.state,
                createdAt: agentJobs.createdAt,
                startedAt: agentJobs.startedAt,
                finishedAt: agentJobs.finishedAt,
                failureKind: agentJobs.failureKind,
                failureMessage: agentJobs.failureMessage,
            })
            .from(agentJobs)
            .where(
                window.repository
                    ? and(gte(agentJobs.createdAt, window.since), eq(agentJobs.repositoryFullName, window.repository))
                    : gte(agentJobs.createdAt, window.since),
            )
            .orderBy(desc(agentJobs.createdAt))
            .limit(QUALITY_JOB_LIMIT)) as JobRow[];

        if (!jobs.length) return { jobs, samples: [] };
        const ids = jobs.map((job) => job.id);
        const [costs, harness] = await Promise.all([this.costs(ids), this.harnessTags(ids, window.since)]);

        const samples = jobs.map((job) => {
            const tag = harness.get(job.id);
            return {
                id: job.id,
                repository: job.repository,
                role: job.role,
                state: job.state,
                createdAt: job.createdAt.toISOString(),
                startedAt: job.startedAt?.toISOString() ?? null,
                finishedAt: job.finishedAt?.toISOString() ?? null,
                failureKind: job.failureKind,
                harnessDocument: tag?.document ?? null,
                harnessVersion: tag?.version ?? null,
                harnessVariant: tag?.variant ?? null,
                costUsd: costs.get(job.id) ?? null,
            };
        });
        return { jobs, samples };
    }

    private async costs(ids: string[]): Promise<Map<string, number>> {
        const rows = await this.db
            .select({ jobId: agentJobCosts.jobId, costUsd: agentJobCosts.costUsd })
            .from(agentJobCosts)
            .where(inArray(agentJobCosts.jobId, ids));
        const costs = new Map<string, number>();
        for (const row of rows) {
            if (row.costUsd === null) continue;
            const value = Number(row.costUsd);
            if (Number.isFinite(value)) costs.set(row.jobId, value);
        }
        return costs;
    }

    /** The harness a job actually ran under; a retry can record it again, so the newest record wins. */
    private async harnessTags(ids: string[], since: Date): Promise<Map<string, { document: string; version: number | null; variant: string | null }>> {
        const rows = await this.db
            .select({ jobId: agentJobEvents.jobId, payload: agentJobEvents.payload })
            .from(agentJobEvents)
            .where(and(inArray(agentJobEvents.jobId, ids), eq(agentJobEvents.type, 'agent.harness'), gte(agentJobEvents.createdAt, since)))
            .orderBy(asc(agentJobEvents.jobId), asc(agentJobEvents.seq))
            .limit(QUALITY_EVENT_LIMIT);
        const tags = new Map<string, { document: string; version: number | null; variant: string | null }>();
        for (const row of rows) {
            const payload = asRecord(row.payload);
            const document = asRecord(payload.document);
            const key = typeof document.key === 'string' && document.key.trim() ? document.key.trim().slice(0, 120) : null;
            if (!key) continue;
            const version = typeof document.version === 'number' && Number.isInteger(document.version) && document.version > 0 ? document.version : null;
            const variant = typeof payload.variant === 'string' && payload.variant.trim() ? payload.variant.trim().slice(0, 60) : null;
            tags.set(row.jobId, { document: key, version, variant });
        }
        return tags;
    }

    /** Tool calls from `agent.span` (preferred: it carries the outcome) and started events, deduplicated by call id. */
    private async toolSamples(jobs: JobRow[], since: Date): Promise<ToolMatrixSample[]> {
        if (!jobs.length) return [];
        const roles = new Map(jobs.map((job) => [job.id, job.role]));
        const rows = await this.db
            .select({ jobId: agentJobEvents.jobId, type: agentJobEvents.type, payload: agentJobEvents.payload, seq: agentJobEvents.seq })
            .from(agentJobEvents)
            .where(and(inArray(agentJobEvents.jobId, [...roles.keys()]), gte(agentJobEvents.createdAt, since), inArray(agentJobEvents.type, ['agent.span', 'agent.tool.started'])))
            .orderBy(asc(agentJobEvents.jobId), asc(agentJobEvents.seq))
            .limit(QUALITY_EVENT_LIMIT);

        const calls = new Map<string, ToolMatrixSample>();
        for (const row of rows) {
            const role = roles.get(row.jobId);
            if (!role) continue;
            const payload = asRecord(row.payload);
            const attributes = asRecord(payload.attributes);
            const tool = row.type === 'agent.span' && payload.kind === 'tool' ? attributes.toolName : payload.toolName;
            if (typeof tool !== 'string' || !tool.trim()) continue;
            const toolCallId = row.type === 'agent.span' && typeof attributes.toolCallId === 'string' ? attributes.toolCallId : typeof payload.toolCallId === 'string' ? payload.toolCallId : null;
            const key = toolCallId ? `${row.jobId}:${toolCallId}` : `${row.jobId}:event:${row.seq}`;
            const ok = row.type === 'agent.span' ? payload.status !== 'error' : undefined;
            const previous = calls.get(key);
            // A span after its started event has the outcome; prefer it over the name-only sample.
            if (previous && row.type !== 'agent.span') continue;
            calls.set(key, { jobId: row.jobId, role, tool: tool.trim().slice(0, 120), ...(ok === undefined ? {} : { ok }) });
        }
        return [...calls.values()];
    }

    /** Named checks from recorded test runs; each row is one run, so the same name repeats across rows. */
    private async checkOutcomes(jobs: JobRow[], since: Date): Promise<CheckOutcome[]> {
        if (!jobs.length) return [];
        const repositories = new Map(jobs.map((job) => [job.id, job.repository]));
        const rows = await this.db
            .select({ id: agentTestRuns.id, jobId: agentTestRuns.jobId, checks: agentTestRuns.checks, createdAt: agentTestRuns.createdAt })
            .from(agentTestRuns)
            .where(and(inArray(agentTestRuns.jobId, [...repositories.keys()]), gte(agentTestRuns.createdAt, since)))
            .orderBy(asc(agentTestRuns.createdAt))
            .limit(QUALITY_TEST_RUN_LIMIT);

        const outcomes: CheckOutcome[] = [];
        for (const row of rows) {
            const repository = repositories.get(row.jobId);
            if (!repository || !Array.isArray(row.checks)) continue;
            const at = row.createdAt.toISOString();
            for (const check of row.checks) {
                const record = asRecord(check);
                const name = typeof record.name === 'string' ? record.name.trim().slice(0, 200) : '';
                const status = record.status;
                if (!name || (status !== 'pass' && status !== 'fail' && status !== 'skipped')) continue;
                outcomes.push({ name, status: status as CheckStatus, runId: row.id, jobId: row.jobId, repository, at });
            }
        }
        return outcomes;
    }
}

interface JobRow {
    id: string;
    repository: string;
    role: string;
    state: string;
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
    failureKind: string | null;
    failureMessage: string | null;
}

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
