import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AgentJobEventsService } from '../services/agent-job-events.service';
import { JobDependenciesService } from './job-dependencies.service';

const TERMINAL_EVENTS = new Set(['job.succeeded', 'job.failed', 'job.cancelled', 'job.timed_out']);

/** Subscribes to finished jobs and releases their dependents without a scheduler edit or a migration. */
@Injectable()
export class DependencyWatcherService implements OnModuleInit {
    private readonly logger = new Logger(DependencyWatcherService.name);

    constructor(
        private readonly events: AgentJobEventsService,
        private readonly dependencies: JobDependenciesService,
    ) {}

    onModuleInit(): void {
        this.events.subscribeAll(({ jobId, event }) => {
            if (!TERMINAL_EVENTS.has(event.type)) return;
            void this.dependencies
                .reconcileDependents(jobId)
                .then((unblocked) => {
                    if (unblocked.length) this.logger.log(`Dependency ${jobId} finished; released ${unblocked.join(', ')}`);
                })
                .catch((error: unknown) => this.logger.warn(`Could not reconcile dependents of ${jobId}: ${String(error)}`));
        });
    }
}
