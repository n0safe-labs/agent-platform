import { Injectable } from '@nestjs/common';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { AgentJobsService } from '../services/agent-jobs.service';
import { AgentJobsRepository, type AgentJob } from '../repositories/agent-jobs.repository';
import { ORPHAN_STATES, childBudgetOf, orphanFinding, type SpawnBudget } from './spawn-budget';

export interface OrphanView {
    jobId: string;
    parentJobId: string;
    state: string;
    reason: string;
    elapsedMinutes: number;
    budget: SpawnBudget;
}

/** Detects sub-agents left queued/running past the budget they were given, and stops them. */
@Injectable()
export class OrphanCleanupService {
    constructor(
        private readonly jobs: AgentJobsService,
        private readonly flags: AgentJobsRepository,
        private readonly events: AgentJobEventsService,
    ) {}

    private async candidates(parentJobId?: string): Promise<AgentJob[]> {
        if (parentJobId) {
            await this.jobs.getJobOrThrow(parentJobId);
            return await this.jobs.listChildren(parentJobId);
        }
        return await this.flags.listInStates([...ORPHAN_STATES], 300);
    }

    private async findings(parentJobId?: string): Promise<Array<{ job: AgentJob; view: OrphanView }>> {
        const now = new Date();
        const out: Array<{ job: AgentJob; view: OrphanView }> = [];
        for (const job of await this.candidates(parentJobId)) {
            const finding = orphanFinding(job, now);
            if (!finding || !job.parentJobId) continue;
            out.push({
                job,
                view: {
                    jobId: job.id,
                    parentJobId: job.parentJobId,
                    state: job.state,
                    reason: finding.reason,
                    elapsedMinutes: Math.round(finding.elapsedMinutes * 10) / 10,
                    budget: finding.budget,
                },
            });
        }
        return out;
    }

    async list(parentJobId?: string): Promise<OrphanView[]> {
        return (await this.findings(parentJobId)).map((entry) => entry.view);
    }

    async cleanup(parentJobId: string | undefined, actor: string): Promise<{ detected: number; cleaned: OrphanView[] }> {
        const found = await this.findings(parentJobId);
        const cleaned: OrphanView[] = [];
        for (const { job, view } of found) {
            const parentId = job.parentJobId;
            if (!parentId) continue;
            try {
                await this.jobs.cancel(job.id, view.reason, actor);
            } catch {
                continue;
            }
            await this.events.record(parentId, 'job.sub_agent_orphaned', {
                level: 'warn',
                message: `Sub-agent ${job.id} stopped: ${view.reason}`,
                payload: { childJobId: job.id, reason: view.reason, budget: childBudgetOf(job), actor },
            });
            cleaned.push(view);
        }
        return { detected: found.length, cleaned };
    }
}
