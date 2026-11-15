import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import {
    agentCapabilityRequests,
    agentDocuments,
    agentJobs,
    agentRepoAccessRequests,
    agentSchedules,
} from '@/config/drizzle/schema';
import { DatabaseService } from '@/core/database/database.service';
import { deriveActivity, type ActivitySources } from './activity.derive';

const text = (value: unknown, fallback = ''): string => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
const cut = (value: string, chars = 180): string => value.replace(/\s+/g, ' ').trim().slice(0, chars);

/**
 * Reads only what needs attention, each source bounded by its own `LIMIT`. All eight reads are ordinary indexed queries;
 * nothing scans a full table and nothing leaves Postgres.
 */
@Injectable()
export class ActivityService {
    constructor(private readonly database: DatabaseService) {}

    private get db() {
        return this.database.db;
    }

    async overview(limit: number) {
        const perSource = Math.min(100, Math.max(5, limit));
        const now = new Date();
        const [jobs, workflows, capabilities, access, schedules] = await Promise.all([
            this.failedJobs(perSource),
            this.workflows(perSource),
            this.capabilityApprovals(perSource),
            this.accessApprovals(perSource),
            this.overdueSchedules(perSource, now),
        ]);
        return deriveActivity({ failedJobs: jobs, workflows, approvals: [...capabilities, ...access], schedules }, Date.now(), limit);
    }

    private async failedJobs(limit: number): Promise<ActivitySources['failedJobs']> {
        const rows = await this.db
            .select({
                id: agentJobs.id,
                title: agentJobs.issueTitle,
                repository: agentJobs.repositoryFullName,
                issueNumber: agentJobs.issueNumber,
                failure: agentJobs.failureMessage,
                finishedAt: agentJobs.finishedAt,
                updatedAt: agentJobs.updatedAt,
            })
            .from(agentJobs)
            .where(inArray(agentJobs.state, ['FAILED', 'TIMED_OUT']))
            .orderBy(desc(sql`coalesce(${agentJobs.finishedAt}, ${agentJobs.updatedAt})`))
            .limit(limit);
        return rows.map((row) => ({
            id: row.id,
            title: row.title ?? `${row.repository}#${row.issueNumber}`,
            repository: row.repository,
            failure: row.failure,
            at: (row.finishedAt ?? row.updatedAt).toISOString(),
        }));
    }

    private async workflows(limit: number): Promise<ActivitySources['workflows']> {
        const rows = await this.db
            .select({ id: agentDocuments.id, scope: agentDocuments.scope, key: agentDocuments.key, data: agentDocuments.data, updatedAt: agentDocuments.updatedAt })
            .from(agentDocuments)
            .where(
                and(
                    eq(agentDocuments.kind, 'workflow-run'),
                    or(
                        sql`${agentDocuments.data}->>'status' = 'paused'`,
                        sql`${agentDocuments.data}->>'status' = 'failed'`,
                        sql`${agentDocuments.data}->>'status' = 'waiting-approval'`,
                    ),
                ),
            )
            .orderBy(desc(agentDocuments.updatedAt))
            .limit(Math.min(100, limit * 2));
        // Every save stores a new document version: keep only the newest row per run (scope + key).
        const seen = new Set<string>();
        const workflows: ActivitySources['workflows'] = [];
        for (const row of rows) {
            const runKey = `${row.scope}\u0000${row.key}`;
            if (seen.has(runKey)) continue;
            seen.add(runKey);
            const data = row.data as { id?: unknown; status?: unknown; workflow?: { name?: unknown }; failure?: { message?: unknown }; pausedAt?: unknown; finishedAt?: unknown };
            const status = data.status === 'paused' ? ('paused' as const) : data.status === 'waiting-approval' ? ('waiting-approval' as const) : ('failed' as const);
            const at = text(status === 'paused' ? data.pausedAt : data.finishedAt, text(data.finishedAt, row.updatedAt.toISOString()));
            workflows.push({
                id: text(data.id, row.id),
                name: text(data.workflow?.name, 'workflow'),
                status,
                scope: row.scope,
                failure: text(data.failure?.message) || null,
                at,
            });
            if (workflows.length >= limit) break;
        }
        return workflows;
    }

    private async capabilityApprovals(limit: number): Promise<ActivitySources['approvals']> {
        const rows = await this.db
            .select({ id: agentCapabilityRequests.id, kind: agentCapabilityRequests.kind, scope: agentCapabilityRequests.scope, reason: agentCapabilityRequests.reason, createdAt: agentCapabilityRequests.createdAt })
            .from(agentCapabilityRequests)
            .where(eq(agentCapabilityRequests.status, 'pending'))
            .orderBy(desc(agentCapabilityRequests.createdAt))
            .limit(limit);
        return rows.map((row) => ({
            id: row.id,
            title: cut(`Agent request waiting: ${row.kind}`),
            detail: cut([row.scope, row.reason].filter(Boolean).join(' · ')),
            link: '/requests',
            at: row.createdAt.toISOString(),
        }));
    }

    private async accessApprovals(limit: number): Promise<ActivitySources['approvals']> {
        const rows = await this.db
            .select({
                id: agentRepoAccessRequests.id,
                repository: agentRepoAccessRequests.repository,
                access: agentRepoAccessRequests.access,
                codePlugin: agentRepoAccessRequests.codePlugin,
                sourceScope: agentRepoAccessRequests.sourceScope,
                reason: agentRepoAccessRequests.reason,
                createdAt: agentRepoAccessRequests.createdAt,
            })
            .from(agentRepoAccessRequests)
            .where(eq(agentRepoAccessRequests.status, 'pending'))
            .orderBy(desc(agentRepoAccessRequests.createdAt))
            .limit(limit);
        return rows.map((row) => ({
            id: row.id,
            title: cut(`${row.access === 'write' ? 'Write' : 'Read'} access waiting: ${row.repository}`),
            detail: cut([row.codePlugin, row.sourceScope, row.reason].filter(Boolean).join(' · ')),
            link: '/approvals',
            at: row.createdAt.toISOString(),
        }));
    }

    private async overdueSchedules(limit: number, now: Date): Promise<ActivitySources['schedules']> {
        const rows = await this.db
            .select({ id: agentSchedules.id, name: agentSchedules.name, scope: agentSchedules.scope, repository: agentSchedules.repository, nextRunAt: agentSchedules.nextRunAt })
            .from(agentSchedules)
            .where(and(eq(agentSchedules.enabled, true), lt(agentSchedules.nextRunAt, now)))
            .orderBy(agentSchedules.nextRunAt)
            .limit(limit);
        return rows.map((row) => ({
            id: row.id,
            name: row.name,
            scope: text(row.scope, text(row.repository, 'everywhere')),
            at: (row.nextRunAt ?? now).toISOString(),
        }));
    }
}
