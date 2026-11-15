import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { WorkflowRunnerService } from './workflow-runner.service';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'timed-out']);

/** Polls active workflow runs: child jobs, due retries, ready steps and SLA deadlines. Never throws into the scheduler. */
@Injectable()
export class WorkflowRunnerTicker {
    private readonly logger = new Logger(WorkflowRunnerTicker.name);
    private ticking = false;

    constructor(private readonly runner: WorkflowRunnerService) {}

    @Interval(30_000)
    async tick(): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            const runs = await this.runner.listRuns();
            for (const run of runs) {
                if (TERMINAL.has(run.status)) continue;
                try {
                    await this.runner.poll(run.runScope, run.id);
                } catch (error) {
                    this.logger.warn(`Workflow run ${run.id} tick failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        } catch (error) {
            this.logger.warn(`Workflow tick failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.ticking = false;
        }
    }
}
