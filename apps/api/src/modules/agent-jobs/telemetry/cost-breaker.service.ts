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
 * the decision; the watcher enforces a hard stop on usage events (cancel action, or a model limit).
 */
@Injectable()
export class CostBreakerService {
    /** Levels already announced per job, so a burst of usage events records one event. */
    private readonly announced = new Set<string>();

    constructor(
        private readonly jobs: AgentJobsService,
        private readonly repository: AgentJobsRepository,
        private readonly events: AgentJobEventsService,
        private readonly costs: CostsService,
    ) {}

    private async decide(job: AgentJob): Promise<{ jobLimits: CostLimits | null; project: Awaited<ReturnType<CostsService['status']>>; model: Awaited<ReturnType<CostsService['modelStatus']>> | null; decision: CostBreakerDecision; spentUsd: number }> {
        const scope = scopeOfJob(job);
        const [cost, project, defaultJobLimit] = await Promise.all([
            this.costs.forJob(job.id).catch(() => null),
            this.costs.status(scope),
            this.costs.defaultJobLimit(scope).catch(() => null),
        ]);
        const spentUsd = cost?.costUsd ?? 0;
        const ownLimits = parseCostLimits(targetOf(job).costLimit);
        // A job without its own ceilings inherits the project's default per-job limit (soft = 80% of it).
        const jobLimits = ownLimits ?? (defaultJobLimit !== null ? { softUsd: round(defaultJobLimit * 0.8), hardUsd: defaultJobLimit } : null);
        const projectLimits = project.budget === null
            ? null
            : { softUsd: project.softBudget ?? round(project.budget * 0.8), hardUsd: project.budget, enforceHard: project.action === 'cancel', spentUsd: project.spent };
        let decision = evaluateCostBreaker(spentUsd, { job: jobLimits, project: projectLimits });
        const model = job.agentModel ? await this.costs.modelStatus(scope, job.agentProvider ?? '', job.agentModel).catch(() => null) : null;
        // A per-model monthly constraint is a hard ceiling of its own, whatever the budget action.
        if (model && model.budget !== null && model.state === 'over') {
            decision = {
                ...decision,
                level: 'hard',
                action: 'stop',
                percent: model.percent,
                message: `The monthly limit of $${model.budget} for ${model.model} is reached ($${model.spent} spent). The run stops.`,
            };
        }
        return { jobLimits, project, model, decision, spentUsd };
    }

    async status(jobId: string) {
        const job = await this.jobs.getJobOrThrow(jobId);
        const { jobLimits, project, model, decision, spentUsd } = await this.decide(job);
        return {
            jobId: job.id,
            scope: scopeOfJob(job),
            spentUsd,
            jobLimits,
            project: { spentUsd: project.spent, budgetUsd: project.budget, softUsd: project.softBudget ?? null, percent: project.percent, state: project.state, action: project.action },
            model: model ? { model: model.model, spentUsd: model.spent, budgetUsd: model.budget, percent: model.percent, state: model.state } : null,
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

    /** True the first time a job reaches a level, so one burst records one event. */
    private announce(jobId: string, level: 'soft' | 'hard'): boolean {
        const key = `${jobId}:${level}`;
        if (this.announced.has(key)) return false;
        this.announced.add(key);
        if (this.announced.size > 5_000) this.announced.clear();
        return true;
    }

    /** Stops a running job when a hard ceiling is crossed; every crossing is recorded once. */
    async enforce(jobId: string, actor = 'cost-breaker'): Promise<{ stopped: boolean; decision: CostBreakerDecision; spentUsd: number }> {
        const job = await this.jobs.getJobOrThrow(jobId);
        const { decision, spentUsd, project } = await this.decide(job);
        const projectOver = project.budget !== null && project.state === 'over';
        if (decision.level === 'soft' && !projectOver && this.announce(job.id, 'soft')) {
            await this.events.record(job.id, 'cost.budget_alert', {
                level: 'warn',
                message: decision.message,
                payload: { actor, spentUsd, softUsd: decision.effectiveSoftUsd, hardUsd: decision.effectiveHardUsd, percent: decision.percent },
            });
        }
        // At 100% the event is recorded even when the action only warns or pauses new work.
        if ((decision.action === 'stop' || projectOver) && this.announce(job.id, 'hard')) {
            const message = projectOver
                ? `The monthly budget of $${project.budget} for ${project.scope} is reached ($${project.spent} spent).${project.action === 'notify' ? ' Jobs keep running (notify).' : project.action === 'block' ? ' New jobs are paused.' : ' Running jobs are stopped.'}`
                : decision.message;
            await this.events.record(job.id, 'cost.budget_exceeded', {
                level: decision.action === 'stop' ? 'error' : 'warn',
                message,
                payload: { actor, spentUsd, softUsd: decision.effectiveSoftUsd, hardUsd: decision.effectiveHardUsd, projectSpentUsd: project.spent, action: decision.action },
            });
        }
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
