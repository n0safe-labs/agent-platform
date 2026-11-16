import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentCapabilityRequests, agentJobs } from '@/config/drizzle/schema';
import { projectOf } from '@/modules/extensions/access';
import type { NotificationEntry, ProjectDigest } from '@agent-platform/api-contracts/modules/notifications';

const WEBHOOK_TIMEOUT_MS = 5_000;
const MAX_ROWS = 300;

const webhookUrlOf = (): string | null => {
    const value = process.env.AGENT_TEAM_NOTIFICATIONS_WEBHOOK?.trim();
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
    } catch {
        return null;
    }
};

/**
 * Team notifications: everything waiting on a person and everything that failed, grouped by project. The digest is
 * the in-app activity entry; `notify` also posts it to an operator-configured webhook. No per-user subscriptions yet.
 */
@Injectable()
export class NotificationsService {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    private async entries(since: Date, project?: string): Promise<Array<{ entry: NotificationEntry; project: string }>> {
        const failures = await this.db
            .select()
            .from(agentJobs)
            .where(and(eq(agentJobs.state, 'FAILED'), gte(agentJobs.finishedAt, since)))
            .orderBy(desc(agentJobs.finishedAt))
            .limit(MAX_ROWS);
        const approvals = await this.db
            .select()
            .from(agentCapabilityRequests)
            .where(and(eq(agentCapabilityRequests.status, 'pending'), gte(agentCapabilityRequests.createdAt, since)))
            .orderBy(desc(agentCapabilityRequests.createdAt))
            .limit(MAX_ROWS);

        const rows: Array<{ entry: NotificationEntry; project: string }> = [
            ...failures.map((row) => ({
                project: projectOf(row),
                entry: {
                    id: `failure:${row.id}`,
                    kind: 'failure' as const,
                    title: `Job failed: ${row.issueTitle ?? `${row.repositoryFullName}#${row.issueNumber}`}`,
                    detail: [row.repositoryFullName, row.failureKind, row.failureMessage].filter(Boolean).join(' · ').slice(0, 500),
                    at: (row.finishedAt ?? row.updatedAt).toISOString(),
                    link: `/jobs/${row.id}`,
                    jobId: row.id,
                    actor: row.triggerActor,
                },
            })),
            ...approvals.map((row) => ({
                project: row.scope,
                entry: {
                    id: `approval:${row.id}`,
                    kind: 'approval' as const,
                    title: `Waiting for approval: ${row.kind}`,
                    detail: row.reason.slice(0, 500) || row.scope,
                    at: row.createdAt.toISOString(),
                    link: `/jobs/${row.jobId}`,
                    jobId: row.jobId,
                    actor: row.decidedBy,
                },
            })),
        ];
        return rows
            .filter((row) => !project || row.project === project)
            .sort((left, right) => Date.parse(right.entry.at) - Date.parse(left.entry.at))
            .slice(0, MAX_ROWS);
    }

    async digests(input: { sinceHours: number; project?: string }): Promise<{ digests: ProjectDigest[]; generatedAt: string; totals: { approvals: number; failures: number; projects: number } }> {
        const since = new Date(Date.now() - input.sinceHours * 3_600_000);
        const grouped = new Map<string, ProjectDigest>();
        for (const { entry, project } of await this.entries(since, input.project)) {
            const digest = grouped.get(project) ?? { project, approvals: [], failures: [], counts: { approvals: 0, failures: 0 } };
            if (entry.kind === 'approval') {
                digest.approvals.push(entry);
                digest.counts.approvals += 1;
            } else {
                digest.failures.push(entry);
                digest.counts.failures += 1;
            }
            grouped.set(project, digest);
        }
        const digests = [...grouped.values()].sort(
            (left, right) => right.counts.approvals + right.counts.failures - (left.counts.approvals + left.counts.failures) || left.project.localeCompare(right.project),
        );
        return {
            digests,
            generatedAt: new Date().toISOString(),
            totals: {
                approvals: digests.reduce((sum, digest) => sum + digest.counts.approvals, 0),
                failures: digests.reduce((sum, digest) => sum + digest.counts.failures, 0),
                projects: digests.length,
            },
        };
    }

    webhookConfigured(): boolean {
        return webhookUrlOf() !== null;
    }

    /** Post each project's digest to the configured webhook. An unconfigured deployment sends nothing and says so. */
    async notify(input: { sinceHours: number; project?: string }): Promise<{ sent: number; errors: string[] }> {
        const url = webhookUrlOf();
        if (!url) return { sent: 0, errors: ['No AGENT_TEAM_NOTIFICATIONS_WEBHOOK is configured'] };
        const { digests, generatedAt } = await this.digests(input);
        let sent = 0;
        const errors: string[] = [];
        for (const digest of digests) {
            try {
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ text: summaryOf(digest), digest, generatedAt }),
                    signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
                });
                if (response.ok) sent += 1;
                else errors.push(`${digest.project}: webhook answered ${response.status}`);
            } catch (error) {
                errors.push(`${digest.project}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return { sent, errors };
    }
}

export function summaryOf(digest: ProjectDigest): string {
    const parts = [`${digest.project}:`];
    if (digest.counts.approvals) parts.push(`${digest.counts.approvals} waiting for approval`);
    if (digest.counts.failures) parts.push(`${digest.counts.failures} failed`);
    return parts.join(' ');
}
