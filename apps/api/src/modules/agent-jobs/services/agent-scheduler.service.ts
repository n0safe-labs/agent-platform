import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { WORKER_RUNTIME, type WorkerRuntime } from '@/core/agent-runtime/worker/worker-runtime.interface';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { AgentWebhookDeliveriesRepository } from '../repositories/agent-webhook-deliveries.repository';
import { AgentJobsService } from './agent-jobs.service';
import { AgentWorkerService } from './agent-worker.service';

/**
 * Persistent, database-backed scheduler.
 *
 * Jobs live in Postgres, so a controller restart loses no queued work: the
 * scheduler simply resumes ticking. Concurrency is enforced with a global budget
 * plus a per-repository budget, and claiming is a compare-and-set so two
 * controller replicas cannot run the same job twice.
 */
@Injectable()
export class AgentSchedulerService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(AgentSchedulerService.name);
    private timer?: ReturnType<typeof setInterval>;
    private ticking = false;
    /** When the webhook delivery ledger was last pruned (it only needs pruning about once a day). */
    private lastPrune = 0;

    constructor(
        private readonly env: EnvService,
        private readonly jobsRepository: AgentJobsRepository,
        private readonly configsRepository: AgentRepositoryConfigsRepository,
        private readonly jobs: AgentJobsService,
        private readonly worker: AgentWorkerService,
        private readonly deliveries: AgentWebhookDeliveriesRepository,
        @Inject(WORKER_RUNTIME) private readonly runtime: WorkerRuntime,
    ) {}

    onModuleInit(): void {
        if (!this.enabled) {
            this.logger.log('Agent scheduler disabled (AGENT_ENABLED != true)');
            return;
        }
        void this.recover();
        const interval = this.env.get('AGENT_SCHEDULER_INTERVAL_MS');
        this.timer = setInterval(() => void this.tick(), interval);
        this.timer.unref?.();
        this.logger.log(`Agent scheduler started (interval ${interval}ms)`);
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    private get enabled(): boolean {
        return this.env.get('AGENT_ENABLED');
    }

    async tick(): Promise<void> {
        if (!this.enabled || this.ticking) return;
        this.ticking = true;
        try {
            const globalMax = this.env.get('AGENT_GLOBAL_MAX_CONCURRENT');
            let active = await this.jobsRepository.countActive();
            const claimable = await this.jobsRepository.listClaimable(20);

            for (const job of claimable) {
                if (active >= globalMax) break;

                const config = await this.configsRepository.findByScope(job.sourcePlugin, job.sourceScope ?? job.repositoryFullName);
                const repoMax = config?.maxConcurrentJobs ?? 1;
                const repoActive = await this.jobsRepository.countActiveByRepository(job.repositoryFullName);
                if (repoActive >= repoMax) continue;

                // Compare-and-set claim: only one caller wins a QUEUED -> SCHEDULING race.
                const claimed = await this.jobsRepository.transition(job.id, ['QUEUED'], 'SCHEDULING');
                if (!claimed) continue;

                active += 1;
                void this.worker.run(claimed).catch((error) => {
                    this.logger.error(`Job ${claimed.id} pipeline crashed: ${sanitizeError(error)}`);
                    void this.worker.cleanup(claimed.id);
                });
            }
        } catch (error) {
            this.logger.error(`Scheduler tick failed: ${sanitizeError(error)}`);
        } finally {
            this.ticking = false;
        }
        await this.pruneDeliveries();
    }

    /** Keep the idempotency ledger bounded: a platform never redelivers a month-old event. Never fails a tick. */
    private async pruneDeliveries(): Promise<void> {
        const dayMs = 24 * 3600 * 1000;
        if (Date.now() - this.lastPrune < dayMs) return;
        this.lastPrune = Date.now();
        try {
            const removed = await this.deliveries.prune(30);
            if (removed) this.logger.log(`Pruned ${removed} webhook deliveries older than 30 days`);
        } catch (error) {
            this.logger.warn(`Could not prune webhook deliveries: ${sanitizeError(error)}`);
        }
    }

    /**
     * Reconcile persisted jobs against runtime state on startup: jobs that were
     * active when the controller died cannot be re-attached safely, so they are
     * failed with a clear reason and their workers reclaimed. Orphaned managed
     * workers are removed.
     */
    async recover(): Promise<void> {
        try {
            const liveWorkers = await this.runtime.listManagedWorkers();
            const liveJobIds = new Set(liveWorkers.map((worker) => worker.jobId).filter(Boolean) as string[]);
            const active = await this.jobsRepository.listActive();
            const activeJobIds = new Set(active.map((job) => job.id));

            for (const job of active) {
                const workerAlive = job.workerId ? liveJobIds.has(job.id) : false;
                await this.jobs
                    .transition(
                        job.id,
                        [
                            'SCHEDULING',
                            'PROVISIONING',
                            'STARTING',
                            'RUNNING',
                            'WAITING_FOR_INPUT',
                            'VALIDATING',
                            'PUBLISHING',
                            'CLEANING_UP',
                        ],
                        'FAILED',
                        {
                            failureKind: 'controller_restart',
                            failureMessage: workerAlive
                                ? 'Controller restarted while the job was active; worker reclaimed'
                                : 'Controller restarted while the job was active',
                            finishedAt: new Date(),
                        },
                        { level: 'warn', message: 'Recovered after controller restart' },
                    )
                    .catch((error) => this.logger.debug(`Recovery transition skipped: ${sanitizeError(error)}`));
                await this.worker.cleanup(job.id);
            }

            for (const worker of liveWorkers) {
                if (!worker.jobId || activeJobIds.has(worker.jobId)) continue;
                try {
                    await this.runtime.stopWorker(worker.workerId);
                    await this.runtime.removeWorker(worker.workerId);
                    this.logger.log(`Removed orphaned agent worker ${worker.workerId}`);
                } catch (error) {
                    this.logger.warn(`Failed to remove orphaned worker ${worker.workerId}: ${sanitizeError(error)}`);
                }
            }
        } catch (error) {
            this.logger.error(`Agent recovery failed: ${sanitizeError(error)}`);
        }
    }
}
