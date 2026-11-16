import { BadRequestException, Injectable } from '@nestjs/common';
import {
    retentionRunSchema,
    type RetentionKind,
    type RetentionKindResult,
    type RetentionOverview,
    type RetentionPolicyView,
    type RetentionRun,
    type RetentionUsage,
} from '@agent-platform/api-contracts/modules/retention';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { actorLabel } from '@/core/auth/principal';
import { RetentionRepository, type KindPolicy } from './retention.repository';
import { RETENTION_BATCH_SIZE, RETENTION_DEFAULTS, eligibleCounts, takeDeletable, validatePolicy } from './retention.logic';

/** Artifacts are directories and go first; jobs last, so their cascades do not hide event counts mid-run. */
const CLEANUP_ORDER: RetentionKind[] = ['artifacts', 'job_events', 'notifications', 'audit', 'finished_jobs'];

const view = (policy: KindPolicy): RetentionPolicyView => {
    const defaults = RETENTION_DEFAULTS[policy.kind];
    return {
        kind: policy.kind,
        label: defaults.label,
        description: defaults.description,
        days: policy.days,
        minKeep: policy.minKeep,
        defaultDays: defaults.days,
        defaultMinKeep: defaults.minKeep,
        minDays: defaults.minDays,
        maxDays: defaults.maxDays,
        maxMinKeep: defaults.maxMinKeep,
        floorDays: defaults.floorDays,
        updatedBy: policy.updatedBy,
        updatedAt: policy.updatedAt?.toISOString() ?? null,
    };
};

/**
 * Retention: what the policies say, what a cleanup would remove, and running it. Every pass is bounded (one batch per
 * kind) and dry-run is the default end to end. There is no scheduler here: the platform has no background retention
 * job, so a cleanup happens only when an administrator asks for one.
 */
@Injectable()
export class RetentionService {
    constructor(private readonly repository: RetentionRepository) {}

    private async measured(kind: RetentionKind, now: Date): Promise<{ usage: RetentionUsage; deletableJobs: string[] }> {
        const policy = await this.repository.policy(kind);
        const counts = await this.repository.measure(kind, now);
        const newer = Math.max(0, counts.total - counts.older);
        const { protectedByMinKeep, deletable } = eligibleCounts(counts.older, newer, policy.minKeep);
        const deletableJobs = deletable ? await this.repository.candidates(kind, now, Math.min(RETENTION_BATCH_SIZE, deletable)) : [];
        // Artifacts only exist for some jobs: count the directories this pass would really remove, not every old job.
        const removable = kind === 'artifacts' ? deletableJobs.length : deletable;
        const bytes = kind === 'artifacts' ? await this.repository.artifactBytesFor(deletableJobs) : null;
        return {
            deletableJobs,
            usage: {
                kind,
                label: RETENTION_DEFAULTS[kind].label,
                total: counts.total,
                eligible: counts.older,
                protectedByMinKeep,
                deletable: removable,
                bytes,
                note:
                    kind === 'artifacts'
                        ? `Measured on disk for the ${deletableJobs.length} job${deletableJobs.length === 1 ? '' : 's'} in the next batch.`
                        : kind === 'audit'
                            ? `Never pruned inside ${RETENTION_DEFAULTS.audit.floorDays} days, whatever the policy says.`
                            : null,
            },
        };
    }

    async overview(): Promise<RetentionOverview> {
        const now = new Date();
        const policies = (await this.repository.policies()).map(view);
        const usage: RetentionUsage[] = [];
        for (const policy of policies) usage.push((await this.measured(policy.kind, now)).usage);
        return { policies, usage, batchSize: RETENTION_BATCH_SIZE, lastRun: await this.lastRun(), estimatedAt: now.toISOString() };
    }

    async setPolicy(kind: RetentionKind, days: number, minKeep: number, actor: string = actorLabel()): Promise<RetentionPolicyView> {
        const checked = validatePolicy(kind, days, minKeep);
        if (!checked.ok) throw new BadRequestException(checked.message);
        await this.repository.setPolicy(kind, checked.days, checked.minKeep, actor);
        return view(await this.repository.policy(kind));
    }

    async cleanup(input: { dryRun?: boolean; kinds?: RetentionKind[] }, actor: string = actorLabel()): Promise<RetentionRun> {
        const dryRun = input.dryRun !== false;
        const selected = input.kinds?.length ? CLEANUP_ORDER.filter((kind) => input.kinds?.includes(kind)) : CLEANUP_ORDER;
        const startedAt = new Date();
        const kinds: RetentionKindResult[] = [];

        for (const kind of selected) {
            const label = RETENTION_DEFAULTS[kind].label;
            try {
                const { usage, deletableJobs } = await this.measured(kind, startedAt);
                const victims = takeDeletable(deletableJobs, { protectedByMinKeep: usage.protectedByMinKeep, deletable: usage.deletable });
                if (dryRun) {
                    kinds.push({
                        kind,
                        label,
                        deleted: 0,
                        eligible: usage.eligible,
                        protectedByMinKeep: usage.protectedByMinKeep,
                        bytesFreed: kind === 'artifacts' ? usage.bytes : null,
                        note: victims.length ? `Would remove ${victims.length} now (batch size ${RETENTION_BATCH_SIZE}).` : 'Nothing past its retention in this pass.',
                    });
                    continue;
                }
                const removed = await this.repository.remove(kind, victims);
                kinds.push({
                    kind,
                    label,
                    deleted: removed.deleted,
                    eligible: usage.eligible,
                    protectedByMinKeep: usage.protectedByMinKeep,
                    bytesFreed: removed.bytesFreed,
                    note:
                        removed.deleted && kind === 'finished_jobs'
                            ? 'The job’s remaining events, checkpoints and access requests were removed with it.'
                            : removed.deleted
                                ? null
                                : 'Nothing past its retention in this pass.',
                });
            } catch (error) {
                kinds.push({
                    kind,
                    label,
                    deleted: 0,
                    eligible: 0,
                    protectedByMinKeep: 0,
                    bytesFreed: null,
                    note: `Could not clean this kind: ${sanitizeError(error).split('\n')[0]}`,
                });
            }
        }

        const finishedAt = new Date();
        const totals = {
            deleted: kinds.reduce((sum, entry) => sum + entry.deleted, 0),
            eligible: kinds.reduce((sum, entry) => sum + entry.eligible, 0),
            bytesFreed: kinds.reduce((sum, entry) => sum + (entry.bytesFreed ?? 0), 0),
        };
        const span = `${Math.max(0, finishedAt.getTime() - startedAt.getTime())} ms`;
        const size = totals.bytesFreed ? `, ${totals.bytesFreed} B freed` : '';
        const result: RetentionRun = {
            dryRun,
            startedAt: startedAt.toISOString(),
            finishedAt: finishedAt.toISOString(),
            batchSize: RETENTION_BATCH_SIZE,
            kinds,
            totals,
            summary: dryRun
                ? `Retention dry run over ${kinds.length} kind${kinds.length === 1 ? '' : 's'} in ${span}: ${totals.eligible} eligible, nothing removed${size}.`
                : `Retention cleaned ${totals.deleted} of ${totals.eligible} eligible rows across ${kinds.length} kind${kinds.length === 1 ? '' : 's'} in ${span}${size}.`,
        };
        if (!dryRun) await this.repository.recordRun(JSON.stringify(result), actor);
        return result;
    }

    private async lastRun(): Promise<RetentionRun | null> {
        const raw = await this.repository.lastRun();
        if (!raw) return null;
        try {
            const parsed = retentionRunSchema.safeParse(JSON.parse(raw));
            return parsed.success ? parsed.data : null;
        } catch {
            return null;
        }
    }
}
