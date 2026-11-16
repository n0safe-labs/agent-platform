import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { capabilitiesContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import type { AgentCapabilityGrantRow, AgentCapabilityRequestRow } from '@/config/drizzle/schema';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { CapabilitiesService } from '../services/capabilities.service';

const kinds = ['web_host', 'budget', 'secret', 'tool', 'approval', 'resources'] as const;
type Kind = (typeof kinds)[number];
const kindOf = (value: string): Kind => ((kinds as readonly string[]).includes(value) ? (value as Kind) : 'approval');

const requestView = (row: AgentCapabilityRequestRow, jobTitle: string) => ({
    id: row.id,
    jobId: row.jobId,
    jobTitle,
    scope: row.scope,
    kind: kindOf(row.kind),
    payload: row.payload as Record<string, never>,
    reason: row.reason,
    status: row.status as 'pending' | 'approved' | 'denied',
    decidedBy: row.decidedBy,
    duration: (row.duration as 'job' | 'week' | 'project' | null) ?? null,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
});

const grantView = (row: AgentCapabilityGrantRow) => ({
    id: row.id,
    scope: row.scope,
    jobId: row.jobId,
    kind: kindOf(row.kind),
    payload: row.payload as Record<string, never>,
    grantedBy: row.grantedBy,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
});

/** What agents asked for and what they were given. Everyone can look; administrators decide. */
@Controller()
export class CapabilitiesController {
    constructor(
        private readonly capabilities: CapabilitiesService,
        private readonly jobs: AgentJobsRepository,
    ) {}

    private async titles(rows: readonly AgentCapabilityRequestRow[]): Promise<Map<string, string>> {
        const titles = new Map<string, string>();
        for (const id of new Set(rows.map((row) => row.jobId))) {
            const job = await this.jobs.findById(id).catch(() => null);
            titles.set(id, job ? `${job.issueTitle ?? `${job.repositoryFullName}#${job.issueNumber}`}` : id.slice(0, 8));
        }
        return titles;
    }

    private async titlesById(ids: Iterable<string | null>): Promise<Map<string, string>> {
        const titles = new Map<string, string>();
        for (const id of new Set(ids)) {
            if (!id || titles.has(id)) continue;
            const job = await this.jobs.findById(id).catch(() => null);
            titles.set(id, job ? `${job.issueTitle ?? `${job.repositoryFullName}#${job.issueNumber}`}` : id.slice(0, 8));
        }
        return titles;
    }

    @Implement(capabilitiesContract.overview)
    overview() {
        return implement(capabilitiesContract.overview).handler(async () => {
            const [requests, grants, catalog] = await Promise.all([this.capabilities.requests(100), this.capabilities.grants(100), this.capabilities.catalog()]);
            const titles = await this.titles(requests);
            return {
                requests: requests.map((row) => requestView(row, titles.get(row.jobId) ?? row.jobId.slice(0, 8))),
                grants: grants.map(grantView),
                catalog: { ...catalog, autoApprove: catalog.autoApprove.map(kindOf) },
            };
        });
    }

    @RequireRole('admin')
    @Implement(capabilitiesContract.decide)
    decide() {
        return implement(capabilitiesContract.decide).handler(async ({ input }) => {
            const row = await this.capabilities.decide(input.id, { approve: input.approve, duration: input.duration, note: input.note }, actorLabel());
            const titles = await this.titles([row]);
            return { request: requestView(row, titles.get(row.jobId) ?? row.jobId.slice(0, 8)) };
        });
    }

    @RequireRole('admin')
    @Implement(capabilitiesContract.revoke)
    revoke() {
        return implement(capabilitiesContract.revoke).handler(async ({ input }) => ({ revoked: await this.capabilities.revoke(input.id, actorLabel()) }));
    }

    @RequireRole('admin')
    @Implement(capabilitiesContract.exportGrants)
    exportGrants() {
        return implement(capabilitiesContract.exportGrants).handler(async () => await this.capabilities.exportGrants());
    }

    @Implement(capabilitiesContract.sla)
    sla() {
        return implement(capabilitiesContract.sla).handler(async ({ input }) => {
            const report = await this.capabilities.approvalSla(input.limit);
            const titles = await this.titlesById(report.entries.map((entry) => entry.jobId));
            const withTitle = report.entries.map((entry) => ({ ...entry, jobTitle: entry.jobId ? (titles.get(entry.jobId) ?? null) : null }));
            const escalated = new Set(report.escalated.map((entry) => entry.id));
            return {
                policy: { dueMinutes: report.policy.dueMinutes, escalateMinutes: report.policy.escalateMinutes, escalationTarget: report.policy.escalationTarget ?? null },
                entries: withTitle,
                escalated: withTitle.filter((entry) => escalated.has(entry.id)),
            };
        });
    }

    @RequireRole('admin')
    @Implement(capabilitiesContract.exportSla)
    exportSla() {
        return implement(capabilitiesContract.exportSla).handler(async () => await this.capabilities.exportApprovalSla());
    }
}
