import { Injectable } from '@nestjs/common';
import { readdir, rm, stat } from 'fs/promises';
import { join } from 'path';
import { and, asc, count, desc, eq, inArray, like, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { EnvService } from '@/config/env/env.module';
import {
    agentCapabilityRequests,
    agentJobEvents,
    agentJobs,
    agentPlatformSettings,
    agentSettingsAudit,
} from '@/config/drizzle/schema';
import type { RetentionKind } from '@agent-platform/api-contracts/modules/retention';
import {
    FAILURE_JOB_STATES,
    RETENTION_DEFAULTS,
    RETENTION_KIND_ORDER,
    TERMINAL_JOB_STATES,
    jobRetentionCutoff,
    retentionCutoff,
    type RetentionPolicy,
} from './retention.logic';

const GLOBAL = 'global';
const RUN_KEY = 'retention.cleaned';
const daysKey = (kind: RetentionKind) => `retention.${kind}.days`;
const minKeepKey = (kind: RetentionKind) => `retention.${kind}.minKeep`;

export interface KindPolicy extends RetentionPolicy {
    kind: RetentionKind;
    updatedBy: string | null;
    updatedAt: Date | null;
}

/** `coalesce(finished_at, updated_at)`: a terminal job without finished_at still ages from its last touch. */
const endedAt = sql`coalesce(${agentJobs.finishedAt}, ${agentJobs.updatedAt})`;

const terminal = () => inArray(agentJobs.state, [...TERMINAL_JOB_STATES]);

/** Rows of this job kind past their window; failures get their longer grace through the per-state cutoff. */
const olderJobs = (days: number, now: Date) =>
    or(
        and(inArray(agentJobs.state, [...FAILURE_JOB_STATES]), lt(endedAt, jobRetentionCutoff('FAILED', days, now))),
        and(notInArray(agentJobs.state, [...FAILURE_JOB_STATES]), lt(endedAt, jobRetentionCutoff('SUCCEEDED', days, now))),
    );

@Injectable()
export class RetentionRepository {
    constructor(
        private readonly databaseService: DatabaseService,
        private readonly env: EnvService,
    ) {}

    private get db() {
        return this.databaseService.db;
    }

    /** Stored policies, from the settings table (unknown or stale keys are ignored). */
    async policies(): Promise<KindPolicy[]> {
        const rows = await this.db.select().from(agentPlatformSettings).where(like(agentPlatformSettings.key, 'retention.%'));
        const byKey = new Map(rows.filter((row) => row.scope === GLOBAL).map((row) => [row.key, row]));
        return RETENTION_KIND_ORDER.map((kind) => {
            const days = byKey.get(daysKey(kind));
            const minKeep = byKey.get(minKeepKey(kind));
            const defaults = RETENTION_DEFAULTS[kind];
            const storedDays = typeof days?.value === 'number' ? days.value : null;
            const storedMin = typeof minKeep?.value === 'number' ? minKeep.value : null;
            return {
                kind,
                days: Math.max(storedDays ?? defaults.days, defaults.floorDays),
                minKeep: storedMin ?? defaults.minKeep,
                updatedBy: (days ?? minKeep)?.updatedBy ?? null,
                updatedAt: (days ?? minKeep)?.updatedAt ?? null,
            };
        });
    }

    async policy(kind: RetentionKind): Promise<KindPolicy> {
        return (await this.policies()).find((entry) => entry.kind === kind) as KindPolicy;
    }

    async setPolicy(kind: RetentionKind, days: number, minKeep: number, actor: string): Promise<void> {
        const previous = await this.policy(kind);
        await this.db.transaction(async (tx) => {
            for (const [key, value, old] of [
                [daysKey(kind), days, previous.days],
                [minKeepKey(kind), minKeep, previous.minKeep],
            ] as const) {
                await tx
                    .insert(agentPlatformSettings)
                    .values({ key, scope: GLOBAL, value, updatedBy: actor })
                    .onConflictDoUpdate({ target: [agentPlatformSettings.key, agentPlatformSettings.scope], set: { value, updatedBy: actor, updatedAt: new Date() } });
                await tx.insert(agentSettingsAudit).values({ key, scope: GLOBAL, old, new: value, actor });
            }
        });
    }

    // ------------------------------------------------------------------ measuring

    private async totalOf(query: Promise<Array<{ n: number }>>): Promise<number> {
        const [row] = await query;
        return Number(row?.n ?? 0);
    }

    /** Exact counts for one kind: everything considered, and everything past its cutoff. */
    async measure(kind: RetentionKind, now: Date): Promise<{ total: number; older: number }> {
        const policy = await this.policy(kind);
        switch (kind) {
            case 'job_events': {
                const cutoff = retentionCutoff(kind, policy.days, now);
                const total = await this.totalOf(this.db.select({ n: count() }).from(agentJobEvents).innerJoin(agentJobs, eq(agentJobEvents.jobId, agentJobs.id)).where(terminal()));
                const older = await this.totalOf(
                    this.db
                        .select({ n: count() })
                        .from(agentJobEvents)
                        .innerJoin(agentJobs, eq(agentJobEvents.jobId, agentJobs.id))
                        .where(and(terminal(), lt(agentJobEvents.createdAt, cutoff))),
                );
                return { total, older };
            }
            case 'finished_jobs':
            case 'artifacts': {
                const total = await this.totalOf(this.db.select({ n: count() }).from(agentJobs).where(terminal()));
                const older = await this.totalOf(this.db.select({ n: count() }).from(agentJobs).where(and(terminal(), olderJobs(policy.days, now))));
                return { total, older };
            }
            case 'audit': {
                const cutoff = retentionCutoff(kind, policy.days, now);
                const total = await this.totalOf(this.db.select({ n: count() }).from(agentSettingsAudit));
                const older = await this.totalOf(this.db.select({ n: count() }).from(agentSettingsAudit).where(lt(agentSettingsAudit.at, cutoff)));
                return { total, older };
            }
            case 'notifications': {
                const cutoff = retentionCutoff(kind, policy.days, now);
                const decided = ne(agentCapabilityRequests.status, 'pending');
                const total = await this.totalOf(this.db.select({ n: count() }).from(agentCapabilityRequests).where(decided));
                const older = await this.totalOf(this.db.select({ n: count() }).from(agentCapabilityRequests).where(and(decided, lt(agentCapabilityRequests.createdAt, cutoff))));
                return { total, older };
            }
        }
    }

    /** The oldest candidates past the cutoff, up to the batch size. */
    async candidates(kind: RetentionKind, now: Date, limit: number): Promise<string[]> {
        const policy = await this.policy(kind);
        switch (kind) {
            case 'job_events': {
                const cutoff = retentionCutoff(kind, policy.days, now);
                const rows = await this.db
                    .select({ id: agentJobEvents.id })
                    .from(agentJobEvents)
                    .innerJoin(agentJobs, eq(agentJobEvents.jobId, agentJobs.id))
                    .where(and(terminal(), lt(agentJobEvents.createdAt, cutoff)))
                    .orderBy(asc(agentJobEvents.createdAt))
                    .limit(limit);
                return rows.map((row) => row.id);
            }
            case 'finished_jobs': {
                const rows = await this.db
                    .select({ id: agentJobs.id })
                    .from(agentJobs)
                    .where(and(terminal(), olderJobs(policy.days, now)))
                    .orderBy(asc(endedAt))
                    .limit(limit);
                return rows.map((row) => row.id);
            }
            case 'artifacts': {
                const rows = await this.db
                    .select({ id: agentJobs.id })
                    .from(agentJobs)
                    .where(and(terminal(), olderJobs(policy.days, now)))
                    .orderBy(asc(endedAt))
                    .limit(limit);
                // A job without a directory is not a candidate; otherwise a pass could pick the same empty jobs forever.
                const withArtifacts: string[] = [];
                for (const row of rows) if (await this.hasArtifacts(row.id)) withArtifacts.push(row.id);
                return withArtifacts;
            }
            case 'audit': {
                const cutoff = retentionCutoff(kind, policy.days, now);
                const rows = await this.db.select({ id: agentSettingsAudit.id }).from(agentSettingsAudit).where(lt(agentSettingsAudit.at, cutoff)).orderBy(asc(agentSettingsAudit.at)).limit(limit);
                return rows.map((row) => row.id);
            }
            case 'notifications': {
                const cutoff = retentionCutoff(kind, policy.days, now);
                const rows = await this.db
                    .select({ id: agentCapabilityRequests.id })
                    .from(agentCapabilityRequests)
                    .where(and(ne(agentCapabilityRequests.status, 'pending'), lt(agentCapabilityRequests.createdAt, cutoff)))
                    .orderBy(asc(agentCapabilityRequests.createdAt))
                    .limit(limit);
                return rows.map((row) => row.id);
            }
        }
    }

    /**
     * Remove the given rows. Artifacts are directories on disk; everything else is a bounded delete that re-checks the
     * protection predicate (an active job can never be removed even if a caller passed its id).
     */
    async remove(kind: RetentionKind, ids: string[]): Promise<{ deleted: number; bytesFreed: number | null }> {
        if (!ids.length) return { deleted: 0, bytesFreed: kind === 'artifacts' ? 0 : null };
        switch (kind) {
            case 'job_events': {
                const rows = await this.db.delete(agentJobEvents).where(inArray(agentJobEvents.id, ids)).returning({ id: agentJobEvents.id });
                return { deleted: rows.length, bytesFreed: null };
            }
            case 'finished_jobs': {
                const rows = await this.db.delete(agentJobs).where(and(inArray(agentJobs.id, ids), terminal())).returning({ id: agentJobs.id });
                return { deleted: rows.length, bytesFreed: null };
            }
            case 'artifacts': {
                let deleted = 0;
                let bytesFreed = 0;
                for (const jobId of ids) {
                    const dir = this.artifactDir(jobId);
                    const exists = await stat(dir).then(() => true).catch(() => false);
                    if (!exists) continue;
                    bytesFreed += await this.artifactBytes(jobId);
                    await rm(dir, { recursive: true, force: true });
                    deleted += 1;
                }
                return { deleted, bytesFreed };
            }
            case 'audit': {
                const rows = await this.db.delete(agentSettingsAudit).where(inArray(agentSettingsAudit.id, ids)).returning({ id: agentSettingsAudit.id });
                return { deleted: rows.length, bytesFreed: null };
            }
            case 'notifications': {
                const rows = await this.db
                    .delete(agentCapabilityRequests)
                    .where(and(inArray(agentCapabilityRequests.id, ids), ne(agentCapabilityRequests.status, 'pending')))
                    .returning({ id: agentCapabilityRequests.id });
                return { deleted: rows.length, bytesFreed: null };
            }
        }
    }

    /** Measured bytes of the artifact directories for these jobs. Best effort: an unreadable file counts as zero. */
    async artifactBytesFor(jobIds: string[]): Promise<number> {
        let total = 0;
        for (const jobId of jobIds) total += await this.artifactBytes(jobId);
        return total;
    }

    private artifactDir(jobId: string): string {
        return join(this.env.get('AGENT_WORKSPACE_ROOT'), 'artifacts', jobId);
    }

    private async hasArtifacts(jobId: string): Promise<boolean> {
        return await stat(this.artifactDir(jobId)).then(() => true).catch(() => false);
    }

    private async artifactBytes(jobId: string): Promise<number> {
        try {
            // Artifacts are stored flat (`index.json` plus one file per artifact); no recursion needed.
            const entries = await readdir(this.artifactDir(jobId), { withFileTypes: true });
            let bytes = 0;
            for (const entry of entries) {
                if (!entry.isFile()) continue;
                bytes += (await stat(join(this.artifactDir(jobId), entry.name)).catch(() => ({ size: 0 }))).size;
            }
            return bytes;
        } catch {
            return 0;
        }
    }

    // ------------------------------------------------------------------ the run record

    /** Append the summary to the settings audit trail; no table of its own, no migration. */
    async recordRun(summary: string, actor: string): Promise<void> {
        await this.db.insert(agentSettingsAudit).values({ key: RUN_KEY, scope: GLOBAL, old: null, new: summary.slice(0, 4000), actor });
    }

    /** The latest recorded run, or null when none was ever applied. */
    async lastRun(): Promise<string | null> {
        const [row] = await this.db.select().from(agentSettingsAudit).where(eq(agentSettingsAudit.key, RUN_KEY)).orderBy(desc(agentSettingsAudit.at)).limit(1);
        return typeof row?.new === 'string' ? row.new : null;
    }
}
