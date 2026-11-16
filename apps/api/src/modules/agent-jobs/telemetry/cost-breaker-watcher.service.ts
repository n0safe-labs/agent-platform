import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { CostsService } from '@/modules/costs/costs.service';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { isTerminal } from '../interfaces/agent-job-state';
import { CostBreakerService } from './cost-breaker.service';

/** Usage events arrive in bursts; one cost check every ten seconds per job is enough to stop a runaway run. */
const CHECK_INTERVAL_MS = 10_000;

/**
 * Turns the breaker from a page read into a control: after usage is recorded, the job and project ceilings are checked
 * and a hard crossing cancels the run. Best-effort: a failure here never breaks the worker.
 */
@Injectable()
export class CostBreakerWatcherService implements OnModuleInit {
    private readonly logger = new Logger(CostBreakerWatcherService.name);
    private readonly lastCheck = new Map<string, number>();

    constructor(
        private readonly events: AgentJobEventsService,
        private readonly repository: AgentJobsRepository,
        private readonly costs: CostsService,
        private readonly breaker: CostBreakerService,
    ) {}

    onModuleInit(): void {
        this.events.subscribeAll(({ jobId, event }) => {
            if (event.type !== 'agent.usage') return;
            const now = Date.now();
            if (now - (this.lastCheck.get(jobId) ?? 0) < CHECK_INTERVAL_MS) return;
            this.lastCheck.set(jobId, now);
            void this.check(jobId);
        });
    }

    private async check(jobId: string): Promise<void> {
        try {
            const job = await this.repository.findById(jobId);
            if (!job || isTerminal(job.state)) return;
            // Recompute from the newest cumulative usage so a missed worker write cannot hide the spend.
            await this.costs.recordForJob(job);
            const result = await this.breaker.enforce(jobId, 'cost-breaker');
            if (result.stopped) this.logger.warn(`Cost breaker stopped job ${jobId}: ${result.decision.message}`);
        } catch (error) {
            this.logger.warn(`Cost breaker check failed for job ${jobId}: ${String(error)}`);
        } finally {
            if (this.lastCheck.size > 2_000) this.lastCheck.clear();
        }
    }
}
