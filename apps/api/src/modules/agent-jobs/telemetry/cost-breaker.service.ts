import { BadRequestException, Injectable } from '@nestjs/common';
import { CostsService, scopeOfJob } from '@/modules/costs/costs.service';
import type { AgentJob } from '../repositories/agent-jobs.repository';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService } from '../services/agent-jobs.service';
import { isTerminal } from '../interfaces/agent-job-state';
import { evaluateCostBreaker, normalizeCostLimits, parseCostLimits, type CostBreakerDecision, type CostLimits } from '../telemetry/cost-breaker';

const targetOf = (job: AgentJob): Record<string, unknown> => (job.target && typeof job.target === 'object' && !Array.isArray(job.target) ? { ...(job.target as Record<string, unknown>) } : {});

const round = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

/**
 * Soft and hard cost ceilings for one job, with the project's monthly budget as the outer ceiling. The job page reads
 * the decision; the watcher enforces the hard stop on every usage event.
 */
@Injectable()
export class CostBreakerService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly repository: AgentJobsRepository,
        private readonly events: AgentJobEventsService,
        private readonly costs: CostsService,
    ) {}

    private async decide(job: AgentJob): Promise<{ jobLimits: CostLimits | null; project: Awaited<ReturnType<CostsService['status']>>; decision: CostBreakerDecision; spentUsd: number }> {
        const scope = scopeOfJob(job);
        const [cost, project] = await Promise.all([this.costs.forJob(job.id).catch(() => null), this.costs.status(scope)]);
        const spentUsd = cost?.costUsd ?? 0;
        const jobLimits = parseCostLimits(targetOf(job).costLimit);
        const projectLimits = project.budget === null ? null : { softUsd: round(project.budget * 0.8), hardUsd: project.budget, enforceHard: project.action === 'block' };
        return { jobLimits, project, decision: evaluateCostBreaker(spentUsd, { job: jobLimits, project: projectLimits }), spentUsd };
    }

    async status(jobId: string) {
        const job = await this.jobs.getJobOrThrow(jobId);
        const { jobLimits, project, decision, spentUsd } = await this.decide(job);
        return {
            jobId: job.id,
            scope: scopeOfJob(job),
            spentUsd,
            jobLimits,
            project: { spentUsd: project.spent, budgetUsd: project.budget, percent: project.percent, state: project.state, action: project.action },
            decision,
        };
    }

    /** Replaces the job ceilings; `{ softUsd: null, hardUsd: null }` (or an empty body) removes them. */
    async setLimits(jobId: string, raw: unknown, actor: string) {
        const job = await this.jobs.getJobOrThrow(jobId);
        const limits = normalizeCostLimits(parseCostLimits(raw));
        const target = targetOf(job);
        if (limits) target.costLimit = limits;
        else delete target.costLimit;
        const updated = await this.repository.patch(job.id, { target: Object.keys(target).length ? target : null });
        if (!updated) throw new BadRequestException(`Job ${job.id} could not be updated`);
        await this.events.record(job.id, 'job.cost_limit_changed', {
            message: limits ? `Cost limits set to ${limits.softUsd ?? '—'} soft / ${limits.hardUsd ?? '—'} hard USD` : 'Cost limits removed',
            payload: { actor, softUsd: limits?.softUsd ?? null, hardUsd: limits?.hardUsd ?? null },
        });
        return await this.status(job.id);
    }

    /** Stops a running job when a hard ceiling is crossed; every crossing is recorded once. */
    async enforce(jobId: string, actor = 'cost-breaker'): Promise<{ stopped: boolean; decision: CostBreakerDecision; spentUsd: number }> {
        const job = await this.jobs.getJobOrThrow(jobId);
        const { decision, spentUsd } = await this.decide(job);
        if (decision.action !== 'stop' || isTerminal(job.state)) return { stopped: false, decision, spentUsd };
        await this.events.record(job.id, 'job.cost_breaker', {
            level: 'error',
            message: decision.message,
            payload: { actor, spentUsd, softUsd: decision.effectiveSoftUsd, hardUsd: decision.effectiveHardUsd, action: 'stop' },
        });
        await this.jobs.cancel(job.id, decision.message, actor);
        return { stopped: true, decision, spentUsd };
    }
}
