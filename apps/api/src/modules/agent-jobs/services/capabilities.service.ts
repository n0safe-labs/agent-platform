import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { SettingsService } from '@/modules/settings/settings.service';
import { McpService } from '@/modules/mcp/services/mcp.service';
import type { AgentCapabilityGrantRow, AgentCapabilityRequestRow, AgentJob } from '@/config/drizzle/schema';
import { AgentCapabilitiesRepository } from '../repositories/agent-capabilities.repository';
import { AgentJobEventsService } from './agent-job-events.service';
import { AgentJobsService } from './agent-jobs.service';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { FollowUpService } from './follow-up.service';
import { UsageService } from '@/modules/extensions/usage.service';
import { ExtensionEventsService } from '@/modules/extensions/extension-events.service';
import { projectScope } from './shared-memory.service';
import { continuationNote, describeCapability, effectiveFrom, judge, NO_GRANTS, parseKinds, type AutoContext, type CapabilityAsk, type CapabilityPayload, type Effective } from '../utils/capability-requests';
import { restrictionsOf } from '../policy/policy';
import { grantsCsv } from '../policy/grant-audit';
import { approvalSlaCsv, evaluateApprovalSla, type ApprovalSlaPolicy, type ApprovalSlaReport } from '../policy/approval-sla';

const WEEK_MS = 7 * 24 * 3_600_000;
/** Only for one job: what a decision about a single run (an approval, more room, a bigger worker) cannot sensibly outlive. */
const JOB_ONLY = new Set(['approval', 'budget', 'resources']);

/**
 * What agents can ask for to finish their work, and what they were given. The agent only REQUESTS (a fenced block); a rule the
 * operator set or a person decides; the grant is applied when the job runs again. Nothing here ever hands an agent a value it
 * was not explicitly given: credentials come from names the operator made requestable.
 */
@Injectable()
export class CapabilitiesService {
    constructor(
        private readonly repository: AgentCapabilitiesRepository,
        private readonly settings: SettingsService,
        private readonly mcp: McpService,
        private readonly events: AgentJobEventsService,
        private readonly jobs: AgentJobsService,
        private readonly jobsRepository: AgentJobsRepository,
        private readonly followUp: FollowUpService,
        private readonly usage: UsageService,
        private readonly extensionEvents: ExtensionEventsService,
    ) {}

    /** What an operator allows to be requested. Names only: values never leave the environment except into an approved worker. */
    async catalog() {
        return {
            secrets: await this.requestableSecrets(),
            tools: await this.mcp.requestableNames().catch((): string[] => []),
            webMode: ((await this.settings.getValue<string>('web.mode').catch(() => 'off')) ?? 'off') as 'off' | 'allowlist' | 'public',
            autoApprove: [...(await this.autoKinds())],
        };
    }

    /** Kinds a rule may approve without a person (Settings → Approvals, else the environment default), for this project when it has its own. */
    private async autoKinds(project?: string): Promise<Set<string>> {
        const value = await this.settings.getValue<string[] | string>('agents.autoApprove', project).catch(() => 'budget');
        return parseKinds(Array.isArray(value) ? value.join(',') : (value ?? ''));
    }

    /** Names an operator made requestable (Settings → Approvals). Names only: values never leave the environment except into an approved worker. */
    async requestableSecrets(): Promise<string[]> {
        const value = await this.settings.getValue<string[] | string>('agents.requestableSecrets').catch(() => []);
        const names = Array.isArray(value) ? value : String(value ?? '').split(',');
        return names.map((name) => name.trim()).filter((name) => /^[A-Z][A-Z0-9_]{1,63}$/.test(name));
    }

    /** The value of an approved secret, read from the controller's environment. Undefined when it is not set. */
    async secretValue(name: string): Promise<string | undefined> {
        return (await this.requestableSecrets()).includes(name) ? process.env[name] || undefined : undefined;
    }

    async effective(job: Pick<AgentJob, 'id' | 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): Promise<Effective> {
        const grants = await this.repository.grantsFor(job.id, projectScope(job));
        return grants.length ? effectiveFrom(grants) : NO_GRANTS;
    }

    // ---------------------------------------------------------------- the agent asks
    async request(
        job: AgentJob,
        asked: readonly CapabilityAsk[],
        options: { autonomous: boolean },
    ): Promise<{ pending: AgentCapabilityRequestRow[]; approved: AgentCapabilityRequestRow[]; denied: AgentCapabilityRequestRow[] }> {
        const context: AutoContext = { autoKinds: await this.autoKinds(projectScope(job)), secrets: await this.requestableSecrets(), tools: await this.mcp.requestableNames().catch((): string[] => []), autonomous: options.autonomous };
        const scope = projectScope(job);
        // A project may limit which kinds of capability its agents may ask for; a restricted ask is refused, not queued.
        const allowedKinds = restrictionsOf(job.policySnapshot).allowedCapabilities;
        const verdicts = asked.map((ask) =>
            allowedKinds.length && !allowedKinds.includes(ask.kind)
                ? { ask, verdict: { decision: 'deny' as const, reason: `this project does not allow ${ask.kind} requests` } }
                : { ask, verdict: judge(ask, context) },
        );
        const rows = await this.repository.createRequests(
            verdicts.map(({ ask, verdict }) => ({
                jobId: job.id,
                scope,
                kind: ask.kind,
                payload: ask.payload as Record<string, unknown>,
                reason: ask.reason,
                status: verdict.decision === 'ask' ? 'pending' : verdict.decision === 'approve' ? 'approved' : 'denied',
                decidedBy: verdict.decision === 'ask' ? null : verdict.decision === 'approve' ? 'rule' : options.autonomous ? 'autonomous mode' : 'rule',
                duration: verdict.decision === 'approve' ? 'job' : null,
                note: verdict.decision === 'ask' ? '' : verdict.reason,
                decidedAt: verdict.decision === 'ask' ? null : new Date(),
            })),
        );
        for (const row of rows.filter((entry) => entry.status === 'approved')) await this.repository.createGrant({ scope, jobId: job.id, kind: row.kind, payload: row.payload, grantedBy: 'rule', requestId: row.id, expiresAt: null });
        const pending = rows.filter((row) => row.status === 'pending');
        const approved = rows.filter((row) => row.status === 'approved');
        const denied = rows.filter((row) => row.status === 'denied');
        for (const row of rows) void this.usage.record('capability_request', job, row.kind);
        for (const row of approved) await this.events.record(job.id, 'job.capability_decided', { message: `Granted by rule: ${describeCapability(row.kind, row.payload as CapabilityPayload)}`, payload: { requestId: row.id, kind: row.kind } });
        for (const row of denied) await this.events.record(job.id, 'job.capability_decided', { level: 'warn', message: `Refused: ${describeCapability(row.kind, row.payload as CapabilityPayload)} (${row.note})`, payload: { requestId: row.id, kind: row.kind } });
        if (pending.length) {
            await this.events.record(job.id, 'agent.capability_requested', {
                level: 'warn',
                message: `The agent asked for ${pending.map((row) => describeCapability(row.kind, row.payload as CapabilityPayload)).join('; ')}`,
                payload: { requests: pending.map((row) => ({ id: row.id, kind: row.kind, payload: row.payload, reason: row.reason })) },
            });
            await this.followUp.needsCapability(job, pending.map((row) => `${describeCapability(row.kind, row.payload as CapabilityPayload)}${row.reason ? `: ${row.reason}` : ''}`));
        }
        return { pending, approved, denied };
    }

    /** Everything was decided on the spot (rules or autonomous mode): run again, from inside the running job. */
    async requeueDecided(job: AgentJob, decided: readonly AgentCapabilityRequestRow[]): Promise<boolean> {
        const note = continuationNote(decided.map((row) => ({ kind: row.kind, payload: row.payload as CapabilityPayload, status: row.status, reason: row.note })));
        return await this.jobs.requeueWithNote(job, ['STARTING', 'RUNNING'], note, 'The platform decided what the agent asked for; the job runs again');
    }

    // ---------------------------------------------------------------- a person decides
    async decide(id: string, input: { approve: boolean; duration: 'job' | 'week' | 'project'; note: string }, actor: string): Promise<AgentCapabilityRequestRow> {
        const existing = await this.repository.findRequest(id);
        if (!existing) throw new NotFoundException('Request not found');
        const duration = JOB_ONLY.has(existing.kind) ? 'job' : input.duration;
        // A credential must exist, and a tool must still be requestable, at the moment of approval too.
        if (input.approve && existing.kind === 'secret' && !(await this.requestableSecrets()).includes(String((existing.payload as CapabilityPayload).name))) throw new ConflictException('That credential is not requestable: add it to AGENT_REQUESTABLE_SECRETS first');
        if (input.approve && existing.kind === 'tool' && !(await this.mcp.requestableNames().catch((): string[] => [])).includes(String((existing.payload as CapabilityPayload).server))) throw new ConflictException('That tool server is not available to request');
        if (input.approve) {
            // The job's own policy may have narrowed further since the ask: approving it would only be ignored when the run starts.
            const job = await this.jobsRepository.findById(existing.jobId).catch(() => null);
            const restrictions = restrictionsOf(job?.policySnapshot);
            if (restrictions.allowedCapabilities.length && !restrictions.allowedCapabilities.includes(existing.kind)) throw new ConflictException(`This project does not allow ${existing.kind} requests`);
            if (existing.kind === 'tool' && restrictions.blockedTools.includes(String((existing.payload as CapabilityPayload).server))) throw new ConflictException('That tool server is blocked by this project’s tool policy');
        }
        const decided = await this.repository.decide(id, { status: input.approve ? 'approved' : 'denied', decidedBy: actor, duration: input.approve ? duration : null, note: input.note });
        if (!decided) throw new ConflictException('This request was already decided');
        if (input.approve) {
            await this.repository.createGrant({
                scope: decided.scope,
                jobId: duration === 'job' ? decided.jobId : null,
                kind: decided.kind,
                payload: decided.payload,
                grantedBy: actor,
                requestId: decided.id,
                expiresAt: duration === 'week' ? new Date(Date.now() + WEEK_MS) : null,
            });
        }
        await this.events.record(decided.jobId, 'job.capability_decided', {
            level: input.approve ? 'info' : 'warn',
            message: `${actor} ${input.approve ? 'approved' : 'denied'}: ${describeCapability(decided.kind, decided.payload as CapabilityPayload)}${input.approve ? (duration === 'job' ? ' for this job' : duration === 'week' ? ' for a week' : ' for the project') : ''}`,
            payload: { requestId: id, approved: input.approve, duration },
        });
        this.extensionEvents.emit({ type: 'capability.decided', at: new Date().toISOString(), jobId: decided.jobId, project: decided.scope, kind: decided.kind, approved: input.approve, by: actor });
        await this.resumeIfDecided(decided.jobId);
        return decided;
    }

    /** Once nothing is pending, queue the job again with the decisions spelled out. */
    private async resumeIfDecided(jobId: string): Promise<void> {
        const requests = await this.repository.requestsForJob(jobId);
        if (requests.some((request) => request.status === 'pending')) return;
        const job = await this.jobsRepository.findById(jobId);
        if (!job || job.state !== 'WAITING_FOR_INPUT') return;
        const recent = requests.filter((request) => request.decidedAt && (!job.startedAt || request.createdAt >= job.startedAt));
        const note = continuationNote(recent.map((row) => ({ kind: row.kind, payload: row.payload as CapabilityPayload, status: row.status, note: row.note })));
        await this.jobs.requeueWithNote(job, ['WAITING_FOR_INPUT'], note, 'The requests were decided; the job runs again');
    }

    hasPending(jobId: string): Promise<boolean> {
        return this.repository.requestsForJob(jobId).then((rows) => rows.some((row) => row.status === 'pending'));
    }

    pendingJobIds(jobIds: readonly string[]) {
        return this.repository.pendingJobIds(jobIds);
    }

    // ---------------------------------------------------------------- the dashboard
    requests(limit = 100) {
        return this.repository.listRequests(limit);
    }

    /** Age and escalate pending requests against the deployment's SLA (minutes in the environment). */
    async approvalSla(limit = 100): Promise<ApprovalSlaReport> {
        const rows = await this.repository.listRequests(limit);
        const policy = this.slaPolicy();
        return evaluateApprovalSla(rows, policy);
    }

    /** The audit export of the SLA view (every request, decided ones included). */
    async exportApprovalSla(limit = 5000): Promise<{ filename: string; csv: string }> {
        const report = await this.approvalSla(limit);
        return { filename: `approval-sla-${new Date().toISOString().slice(0, 10)}.csv`, csv: approvalSlaCsv(report) };
    }

    private slaPolicy(): ApprovalSlaPolicy {
        const positive = (name: string, fallback: number): number => {
            const value = Number(process.env[name]);
            return Number.isFinite(value) && value > 0 ? value : fallback;
        };
        const dueMinutes = positive('AGENT_APPROVAL_SLA_MINUTES', 30);
        return {
            dueMinutes,
            escalateMinutes: Math.max(dueMinutes, positive('AGENT_APPROVAL_ESCALATE_MINUTES', 120)),
            ...(process.env.AGENT_APPROVAL_ESCALATION_TARGET ? { escalationTarget: process.env.AGENT_APPROVAL_ESCALATION_TARGET } : {}),
        };
    }

    grants(limit = 100): Promise<AgentCapabilityGrantRow[]> {
        return this.repository.listActiveGrants(limit);
    }

    /** Active, expired and revoked grants as CSV (the audit trail). */
    async exportGrants(limit = 5000): Promise<{ filename: string; csv: string }> {
        const rows = await this.repository.listGrants(limit);
        return { filename: `capability-grants-${new Date().toISOString().slice(0, 10)}.csv`, csv: grantsCsv(rows) };
    }

    /** Records the grants a run no longer has because they expired. Called once per run. */
    async noteExpired(job: Pick<AgentJob, 'id' | 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): Promise<void> {
        const expired = await this.repository.expiredGrantsFor(job.id, projectScope(job)).catch((): AgentCapabilityGrantRow[] => []);
        if (!expired.length) return;
        await this.events.record(job.id, 'job.capability_expired', {
            level: 'warn',
            message: `${expired.length} grant${expired.length === 1 ? '' : 's'} expired and no longer apply: ${expired.map((row) => describeCapability(row.kind, row.payload as CapabilityPayload)).join('; ')}`,
            payload: { grants: expired.map((row) => ({ id: row.id, kind: row.kind, expiresAt: row.expiresAt?.toISOString() ?? null })) },
        });
    }

    /** Withdraws a grant. The row stays (revoked, expired now) so the audit export keeps it. */
    async revoke(id: string, by: string): Promise<boolean> {
        const revoked = await this.repository.revokeGrant(id, by);
        if (!revoked) return false;
        const jobId = revoked.jobId ?? (revoked.requestId ? ((await this.repository.findRequest(revoked.requestId))?.jobId ?? null) : null);
        if (jobId) {
            await this.events.record(jobId, 'job.capability_revoked', {
                level: 'warn',
                message: `${by} revoked: ${describeCapability(revoked.kind, revoked.payload as CapabilityPayload)}`,
                payload: { grantId: id, kind: revoked.kind },
            });
        }
        this.extensionEvents.emit({ type: 'capability.decided', at: new Date().toISOString(), jobId: jobId ?? '', project: revoked.scope, kind: revoked.kind, approved: false, by });
        return true;
    }
}
