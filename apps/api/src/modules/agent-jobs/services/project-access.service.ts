import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { PlatformEventsService } from '@/core/events/platform-events.service';
import { AgentJobsRepository, type AgentJob } from '../repositories/agent-jobs.repository';
import type { AgentRepositoryConfig } from '../repositories/agent-repository-configs.repository';
import { AgentProjectAccessRepository, type AgentRepoAccessRequest, type AgentScopeRepository, type RepoAccessMode } from '../repositories/agent-project-access.repository';
import { REPOSITORY_PATTERN, mentionedRepositories, mergeGrants, unmetRequests, type AccessRequest, type RepoGrant } from '../utils/access-requests';
import { AgentJobEventsService } from './agent-job-events.service';
import { PlatformLinksService } from './platform-links.service';
import { FollowUpService } from './follow-up.service';

/**
 * What a job may touch besides its primary repository, and the loop that lets the agent ask for more:
 * the agent asks (an `agent-access` block), the job parks, an admin approves for the job or for the whole project,
 * and the job runs again with the new checkouts.
 */
@Injectable()
export class ProjectAccessService {
    constructor(
        private readonly repository: AgentProjectAccessRepository,
        private readonly jobs: AgentJobsRepository,
        private readonly events: AgentJobEventsService,
        private readonly followUp: FollowUpService,
        private readonly registry: PluginRegistry,
        private readonly platformEvents: PlatformEventsService,
        private readonly links: PlatformLinksService,
    ) {}

    // ------------------------------------------------------------------ grants
    async grantsFor(job: AgentJob, config: Pick<AgentRepositoryConfig, 'scopeRepositories'> | null): Promise<RepoGrant[]> {
        const scope = job.sourceScope ?? job.repositoryFullName;
        const legacy: RepoGrant[] = (config?.scopeRepositories ?? []).map((repository) => ({
            codePlugin: job.codePlugin,
            repository,
            access: 'read',
            purpose: '',
            baseBranch: null,
            via: 'legacy',
        }));
        const project: RepoGrant[] = (await this.repository.listRepositories(job.sourcePlugin, scope)).map((row) => ({
            codePlugin: row.codePlugin,
            repository: row.repository,
            access: row.access === 'write' ? 'write' : 'read',
            purpose: row.purpose,
            baseBranch: row.baseBranch,
            via: 'project',
        }));
        const approved: RepoGrant[] = (await this.repository.requestsForJob(job.id))
            .filter((request) => request.status === 'approved')
            .map((request) => ({
                codePlugin: request.codePlugin,
                repository: request.repository,
                access: request.access === 'write' ? 'write' : 'read',
                purpose: request.reason,
                baseBranch: null,
                via: 'request',
            }));
        return mergeGrants({ codePlugin: job.codePlugin, repository: job.repositoryFullName }, [...legacy, ...project, ...approved]);
    }

    /** The concrete repositories platform links give this work, with the strongest access each link allows. */
    private async linkedRepositories(job: AgentJob): Promise<Array<{ codePlugin: string; repository: string; access: 'read' | 'write' }>> {
        const subject = { sourcePlugin: job.sourcePlugin, scope: job.sourceScope ?? job.repositoryFullName, role: job.role, kind: job.targetType };
        const targets = await this.links.reachable(subject).catch(() => []);
        return targets
            .filter((target) => target.kind === 'repository' && (target.capabilities.includes('code-read') || target.capabilities.includes('code-write')))
            .map((target) => ({ codePlugin: target.platform, repository: target.scope, access: target.capabilities.includes('code-write') ? ('write' as const) : ('read' as const) }));
    }

    /** What an administrator already refused for this job: never granted again behind their back, even if a ticket or a link names it. */
    private async deniedKeys(job: AgentJob): Promise<Set<string>> {
        return new Set((await this.repository.requestsForJob(job.id)).filter((request) => request.status === 'denied').map((request) => `${request.codePlugin}:${request.repository.toLowerCase()}`));
    }

    /**
     * Repositories the ticket itself names (the portal ticket that is really about `admin-api`) that a platform link
     * already covers: granted up front at the link's access level, so the agent starts with them instead of asking.
     */
    async mentionedGrants(job: AgentJob, ticketText: string, limit = 3): Promise<RepoGrant[]> {
        if (!ticketText.trim()) return [];
        const denied = await this.deniedKeys(job);
        const linked = (await this.linkedRepositories(job)).filter((entry) => !denied.has(`${entry.codePlugin}:${entry.repository.toLowerCase()}`));
        return mentionedRepositories(ticketText, linked)
            .slice(0, limit)
            .map((entry) => ({ codePlugin: entry.codePlugin, repository: entry.repository, access: entry.access, purpose: 'Named in the ticket; allowed by a platform link', baseBranch: null, via: 'link' as const }));
    }

    /**
     * What the agent may ask for, to tell it in its prompt. Linked repositories are approved on the spot; repositories the
     * ticket names that the bot can see but no link covers wait for an administrator. Bounded: a prompt is not a directory.
     */
    async requestable(job: AgentJob, ticketText: string, grants: readonly RepoGrant[]): Promise<Array<{ codePlugin: string; repository: string; access: 'read' | 'write'; preApproved: boolean }>> {
        const have = new Set([`${job.codePlugin}:${job.repositoryFullName.toLowerCase()}`, ...grants.map((grant) => `${grant.codePlugin}:${grant.repository.toLowerCase()}`), ...(await this.deniedKeys(job))]);
        const key = (entry: { codePlugin: string; repository: string }) => `${entry.codePlugin}:${entry.repository.toLowerCase()}`;
        const linked = (await this.linkedRepositories(job)).filter((entry) => !have.has(key(entry)));
        const out = linked.slice(0, 25).map((entry) => ({ ...entry, preApproved: true }));
        if (ticketText.trim()) {
            try {
                const host = await this.registry.codeHost(job.codePlugin);
                const visible = (await host.facet.listRepositories(host.ctx)).map((repo) => ({ codePlugin: job.codePlugin, repository: repo.fullName }));
                const named = mentionedRepositories(ticketText, visible).filter((entry) => !have.has(key(entry)) && !linked.some((l) => key(l) === key(entry)));
                for (const entry of named.slice(0, 5)) out.push({ ...entry, access: 'write', preApproved: false });
            } catch {
                // The platform is down or disabled: the linked list alone is still useful.
            }
        }
        return out;
    }

    // ------------------------------------------------------------------ the agent asks
    /**
     * Record the requests the job does not already satisfy. A repository the bot cannot reach, or on a platform that
     * cannot host code, is reported and dropped. One a platform link already allows (for read or write) is approved on
     * the spot, by the link; the rest wait for an administrator.
     */
    async request(job: AgentJob, grants: readonly RepoGrant[], requests: readonly AccessRequest[], options: { auto?: boolean; decline?: boolean } = {}): Promise<{ pending: AgentRepoAccessRequest[]; approved: AgentRepoAccessRequest[]; declined: AgentRepoAccessRequest[]; problems: string[] }> {
        const problems: string[] = [];
        const valid: AccessRequest[] = [];
        for (const request of unmetRequests({ codePlugin: job.codePlugin, repository: job.repositoryFullName }, grants, requests)) {
            try {
                const host = await this.registry.codeHost(request.codePlugin);
                // The bot must be able to reach it: a typo or a stranger's repository is refused here, not at checkout time.
                const reachable = await host.facet.listRepositories(host.ctx).catch(() => []);
                if (reachable.length && !reachable.some((repo) => repo.fullName.toLowerCase() === request.repository.toLowerCase())) {
                    problems.push(`${request.repository}: not accessible to the bot on ${host.plugin.manifest.name}`);
                    continue;
                }
                valid.push(request);
            } catch {
                problems.push(`${request.repository}: “${request.codePlugin}” is not a connected code platform`);
            }
        }
        // A request already decided for this job is not asked again.
        const previous = await this.repository.requestsForJob(job.id);
        const fresh = valid.filter(
            (request) => !previous.some((p) => p.codePlugin === request.codePlugin && p.repository.toLowerCase() === request.repository.toLowerCase() && p.access === request.access),
        );
        const subject = { sourcePlugin: job.sourcePlugin, scope: job.sourceScope ?? job.repositoryFullName, role: job.role, kind: job.targetType };
        const rows = [];
        for (const request of fresh) {
            const link = options.auto === false ? null : await this.links.allows(subject, request.access === 'write' ? 'code-write' : 'code-read', { platform: request.codePlugin, scope: request.repository });
            rows.push({
                jobId: job.id,
                sourcePlugin: job.sourcePlugin,
                sourceScope: subject.scope,
                codePlugin: request.codePlugin,
                repository: request.repository,
                access: request.access,
                reason: request.reason,
                // Autonomous jobs never wait for an administrator: what no link allows is declined on the spot.
                status: link ? 'approved' : options.decline ? 'denied' : 'pending',
                decidedBy: link ? `link:${link.name || link.id.slice(0, 8)}` : options.decline ? 'autonomous mode' : null,
                decidedAt: link || options.decline ? new Date() : null,
            });
        }
        const created = await this.repository.createRequests(rows);
        const pending = created.filter((row) => row.status === 'pending');
        const approved = created.filter((row) => row.status === 'approved');
        const declined = created.filter((row) => row.status === 'denied');
        if (declined.length) {
            await this.events.record(job.id, 'job.access_decided', {
                level: 'warn',
                message: `Not granted (autonomous mode, no platform link allows it): ${declined.map((r) => `${r.repository} (${r.access})`).join(', ')}`,
                payload: { auto: true, requests: declined.map((r) => ({ id: r.id, repository: r.repository, access: r.access, by: r.decidedBy })) },
            });
        }
        if (approved.length) {
            await this.events.record(job.id, 'job.access_decided', {
                message: `Approved by a platform link: ${approved.map((r) => `${r.repository} (${r.access})`).join(', ')}`,
                payload: { auto: true, requests: approved.map((r) => ({ id: r.id, repository: r.repository, access: r.access, by: r.decidedBy })) },
            });
        }
        if (pending.length) {
            await this.events.record(job.id, 'agent.access_requested', {
                level: 'warn',
                message: `The agent asked for ${pending.map((r) => `${r.repository} (${r.access})`).join(', ')}`,
                payload: { requests: pending.map((r) => ({ id: r.id, codePlugin: r.codePlugin, repository: r.repository, access: r.access, reason: r.reason })) },
            });
            await this.followUp.needsAccess(job, pending);
            this.platformEvents.emit('access', `repo-access:${job.id}`);
        }
        return { pending, approved, declined, problems };
    }

    /** Which of these jobs wait for an administrator's decision (one query). */
    pendingJobIds(jobIds: string[]): Promise<Set<string>> {
        return this.repository.pendingJobIds(jobIds);
    }

    /** Whether the job is waiting for an administrator to decide (a reply on the thread must not resume it). */
    async hasPending(jobId: string): Promise<boolean> {
        return (await this.repository.requestsForJob(jobId)).some((request) => request.status === 'pending');
    }

    /**
     * Links approved everything the agent asked for: run the job again right away (same job, new container) so the
     * granted checkouts are seeded. Called from inside the running job, so its worker is cleaned up as it returns.
     */
    async requeueApproved(job: AgentJob, approved: readonly AgentRepoAccessRequest[]): Promise<boolean> {
        const continuation = [
            'Repository access approved by a platform link:',
            '',
            ...approved.map((r) => `- ${r.repository} (${r.access}): GRANTED`),
            '',
            'Continue the task with the repositories you now have.',
        ].join('\n');
        const updated = await this.jobs.transition(job.id, ['STARTING', 'RUNNING'], 'QUEUED', {
            ...(job.prompt ? { prompt: `${job.prompt}\n\n${continuation}` } : { triggerRequest: [job.triggerRequest, continuation].filter(Boolean).join('\n\n') }),
        });
        if (updated) await this.events.record(job.id, 'job.input_provided', { message: 'Access granted by a link; the job runs again' });
        return Boolean(updated);
    }

    // ------------------------------------------------------------------ an admin decides
    listRequests(status?: 'pending' | 'decided' | 'all'): Promise<AgentRepoAccessRequest[]> {
        if (status === 'pending') return this.repository.listRequests(['pending']);
        if (status === 'decided') return this.repository.listRequests(['approved', 'denied']);
        return this.repository.listRequests();
    }

    requestsForJob(jobId: string): Promise<AgentRepoAccessRequest[]> {
        return this.repository.requestsForJob(jobId);
    }

    async decide(id: string, input: { approve: boolean; remember?: boolean }, actor: string): Promise<AgentRepoAccessRequest> {
        const existing = await this.repository.findRequest(id);
        if (!existing) throw new NotFoundException('Access request not found');
        const decided = await this.repository.decide(id, { status: input.approve ? 'approved' : 'denied', remember: Boolean(input.approve && input.remember), decidedBy: actor });
        if (!decided) throw new ConflictException('This request was already decided');
        if (decided.remember) {
            await this.repository.upsertRepository({
                sourcePlugin: decided.sourcePlugin,
                sourceScope: decided.sourceScope,
                codePlugin: decided.codePlugin,
                repository: decided.repository,
                access: decided.access === 'write' ? 'write' : 'read',
                purpose: decided.reason,
                baseBranch: null,
                updatedBy: actor,
            });
            this.platformEvents.emit('policies', `scope-repo:${decided.sourcePlugin}:${decided.sourceScope}`);
        }
        await this.events.record(decided.jobId, 'job.access_decided', {
            message: `${actor} ${input.approve ? 'approved' : 'denied'} ${decided.repository} (${decided.access})${decided.remember ? ' for the whole project' : ''}`,
            payload: { requestId: id, approved: input.approve, remember: decided.remember },
        });
        await this.resumeIfDecided(decided.jobId);
        this.platformEvents.emit('access', `repo-access:${decided.jobId}`);
        return decided;
    }

    /** Once nothing is pending, queue the job again with the decisions spelled out; the next run seeds the new checkouts. */
    private async resumeIfDecided(jobId: string): Promise<void> {
        const requests = await this.repository.requestsForJob(jobId);
        if (requests.some((request) => request.status === 'pending')) return;
        const job = await this.jobs.findById(jobId);
        if (!job || job.state !== 'WAITING_FOR_INPUT') return;
        const recent = requests.filter((request) => request.decidedAt && (!job.startedAt || request.createdAt >= job.startedAt));
        const continuation = [
            'Repository access decisions from an administrator:',
            '',
            ...recent.map((r) => `- ${r.repository} (${r.access}): ${r.status === 'approved' ? 'GRANTED' : 'DENIED'}`),
            '',
            'Continue the task with the repositories you now have. Do not ask again for a denied repository; explain in your summary what could not be done without it.',
        ].join('\n');
        const updated = await this.jobs.transition(jobId, ['WAITING_FOR_INPUT'], 'QUEUED', {
            agentHostUrl: null,
            workerId: null,
            lastHeartbeatAt: null,
            ...(job.prompt ? { prompt: `${job.prompt}\n\n${continuation}` } : { triggerRequest: [job.triggerRequest, continuation].filter(Boolean).join('\n\n') }),
        });
        if (updated) await this.events.record(jobId, 'job.input_provided', { message: 'Access decided; the job runs again' });
    }

    // ------------------------------------------------------------------ project repositories (admin)
    listRepositories(sourcePlugin?: string, sourceScope?: string): Promise<AgentScopeRepository[]> {
        return this.repository.listRepositories(sourcePlugin, sourceScope);
    }

    async saveRepository(
        input: { sourcePlugin: string; sourceScope: string; codePlugin: string; repository: string; access: RepoAccessMode; purpose?: string; baseBranch?: string | null },
        actor: string,
    ): Promise<AgentScopeRepository> {
        const repository = input.repository.trim();
        if (!REPOSITORY_PATTERN.test(repository)) throw new BadRequestException('Repository must look like owner/name');
        let code;
        try {
            code = await this.registry.codeHost(input.codePlugin);
        } catch (error) {
            throw new BadRequestException(error instanceof Error ? error.message : `“${input.codePlugin}” cannot host code`);
        }
        // Same rule as bindings: the bot must be able to reach it. A platform that cannot list repositories is trusted.
        const reachable = await code.facet.listRepositories(code.ctx).catch(() => []);
        if (reachable.length && !reachable.some((repo) => repo.fullName.toLowerCase() === repository.toLowerCase())) {
            throw new BadRequestException(`${repository} is not accessible to the bot on ${code.plugin.manifest.name}`);
        }
        const row = await this.repository.upsertRepository({
            sourcePlugin: input.sourcePlugin,
            sourceScope: input.sourceScope,
            codePlugin: input.codePlugin,
            repository,
            access: input.access,
            purpose: (input.purpose ?? '').trim().slice(0, 1000),
            baseBranch: input.baseBranch?.trim() || null,
            updatedBy: actor,
        });
        this.platformEvents.emit('policies', `scope-repo:${row.sourcePlugin}:${row.sourceScope}`);
        return row;
    }

    async removeRepository(id: string): Promise<boolean> {
        const removed = await this.repository.removeRepository(id);
        if (removed) this.platformEvents.emit('policies', `scope-repo:${id}`);
        return removed;
    }
}
