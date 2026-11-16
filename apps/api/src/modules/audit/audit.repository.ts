import { Injectable } from '@nestjs/common';
import { desc, eq, inArray } from 'drizzle-orm';
import type { AuditEntry } from '@agent-platform/api-contracts/modules/audit';
import { DatabaseService } from '@/core/database/database.service';
import { agentCapabilityGrants, agentCapabilityRequests, agentJobEvents, agentJobs, agentSettingsAudit } from '@/config/drizzle/schema';
import { describeToolEvent } from './audit-query';

/** Events that represent a tool call (harness tool starts, the platform gateway's own audit, refusals). */
const TOOL_EVENT_TYPES = ['tool.started', 'agent.tool_audit', 'agent.tool_refused', 'agent.action_performed'] as const;
const SOURCE_LIMIT = 500;

/**
 * Reads the audit sources straight from their tables. Grants and approvals keep their own history (a revoked grant is
 * not deleted); setting changes are the settings audit; tool calls are the job event log. Nothing here writes.
 */
@Injectable()
export class AuditRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async grants(limit = SOURCE_LIMIT): Promise<AuditEntry[]> {
        const rows = await this.db.select().from(agentCapabilityGrants).orderBy(desc(agentCapabilityGrants.createdAt)).limit(limit);
        return rows.map((row) => {
            const revoked = typeof row.payload?.revokedAt === 'string';
            return {
                id: `grant:${row.id}`,
                kind: 'grant' as const,
                at: row.createdAt.toISOString(),
                project: row.scope,
                jobId: row.jobId,
                actor: row.grantedBy,
                summary: `${revoked ? 'Revoked' : 'Granted'} ${row.kind}${row.jobId ? ' to one job' : ' to the project'}`,
                outcome: revoked ? 'revoked' : row.expiresAt && row.expiresAt.getTime() <= Date.now() ? 'expired' : 'granted',
                detail: { kind: row.kind, payload: row.payload, expiresAt: row.expiresAt?.toISOString() ?? null, requestId: row.requestId },
            };
        });
    }

    async approvals(limit = SOURCE_LIMIT): Promise<AuditEntry[]> {
        const rows = await this.db.select().from(agentCapabilityRequests).orderBy(desc(agentCapabilityRequests.createdAt)).limit(limit);
        return rows.map((row) => ({
            id: `approval:${row.id}`,
            kind: 'approval' as const,
            at: (row.decidedAt ?? row.createdAt).toISOString(),
            project: row.scope,
            jobId: row.jobId,
            actor: row.decidedBy,
            summary: `Approval ${row.status}: ${row.kind}${row.reason ? ` — ${row.reason.slice(0, 160)}` : ''}`,
            outcome: row.status,
            detail: { kind: row.kind, payload: row.payload, duration: row.duration, note: row.note, requestedAt: row.createdAt.toISOString() },
        }));
    }

    async policyChanges(limit = SOURCE_LIMIT): Promise<AuditEntry[]> {
        const rows = await this.db.select().from(agentSettingsAudit).orderBy(desc(agentSettingsAudit.at)).limit(limit);
        return rows.map((row) => ({
            id: `policy:${row.id}`,
            kind: 'policy-change' as const,
            at: row.at.toISOString(),
            project: row.scope,
            jobId: null,
            actor: row.actor,
            summary: `Setting ${row.key} changed`,
            outcome: 'changed',
            detail: { key: row.key, old: row.old, new: row.new },
        }));
    }

    async toolCalls(limit = SOURCE_LIMIT): Promise<AuditEntry[]> {
        const rows = await this.db
            .select({ event: agentJobEvents, job: agentJobs })
            .from(agentJobEvents)
            .innerJoin(agentJobs, eq(agentJobEvents.jobId, agentJobs.id))
            .where(inArray(agentJobEvents.type, [...TOOL_EVENT_TYPES]))
            .orderBy(desc(agentJobEvents.createdAt))
            .limit(limit);
        return rows.map(({ event, job }) => {
            const described = describeToolEvent(event.type, event.payload, event.message);
            return {
                id: `tool:${event.id}`,
                kind: 'tool-call' as const,
                at: event.createdAt.toISOString(),
                project: `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`,
                jobId: event.jobId,
                actor: job.triggerActor ?? job.role,
                summary: described.summary,
                outcome: described.outcome,
                detail: { type: event.type, tool: described.tool, level: event.level, payload: event.payload },
            };
        });
    }

    /** All sources, newest-first within each source; the pure query sorts the merge. */
    async all(limit = SOURCE_LIMIT): Promise<AuditEntry[]> {
        const [grants, approvals, policyChanges, toolCalls] = await Promise.all([this.grants(limit), this.approvals(limit), this.policyChanges(limit), this.toolCalls(limit)]);
        return [...grants, ...approvals, ...policyChanges, ...toolCalls];
    }
}
