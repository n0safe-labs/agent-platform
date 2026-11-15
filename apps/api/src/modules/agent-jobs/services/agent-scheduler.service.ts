import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { WORKER_RUNTIME, type WorkerRuntime } from '@/core/agent-runtime/worker/worker-runtime.interface';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { AgentWebhookDeliveriesRepository } from '../repositories/agent-webhook-deliveries.repository';
import { WorkerDrain } from '../runtime-adapters/draining';
import type { CapabilityState, RuntimeCapability } from '../runtime-adapters/runtime-adapter';
import {
    applyWarmPool as runWarmPoolPolicy,
    buildCapacitySnapshot,
    canAdmit,
    checkCapabilities,
    chooseCanary,
    orderClaimable,
    quotaLimitsFrom,
    quotaRequestFor,
    requiredCapabilitiesFor,
    resolveCanaryConfig,
    retryAt,
    warmPoolPolicyFrom,
    withClaim,
    type CapacitySnapshot,
} from '../scheduling/scheduler-policy';
import { AgentJobsService } from './agent-jobs.service';
import { AgentRuntimeCapabilitiesService } from './agent-runtime-capabilities.service';
import { AgentWorkerService } from './agent-worker.service';

/**
 * Persistent, database-backed scheduler.
 *
 * Jobs live in Postgres, so a controller restart loses no queued work: the
 * scheduler simply resumes ticking. Concurrency is enforced with a global budget,
 * per-project/user/model admission, and a compare-and-set claim so two controller
 * replicas cannot run the same job twice. Claims are ordered fairly per project
 * without ever crossing a priority boundary.
 */
@Injectable()
export class AgentSchedulerService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(AgentSchedulerService.name);
    private timer?: ReturnType<typeof setInterval>;
    private ticking = false;
    /** When the webhook delivery ledger was last pruned (it only needs pruning about once a day). */
    private lastPrune = 0;
    /** Claim gate: new work stops the moment shutdown starts, in-flight work keeps its slot until it settles. */
    private readonly drain = new WorkerDrain('scheduler');
    /** A job missing a runtime feature is only reported once per process, not once per tick. */
    private readonly capabilityWarnings = new Set<string>();

    constructor(
        private readonly env: EnvService,
        private readonly jobsRepository: AgentJobsRepository,
        private readonly configsRepository: AgentRepositoryConfigsRepository,
        private readonly jobs: AgentJobsService,
        private readonly worker: AgentWorkerService,
        private readonly deliveries: AgentWebhookDeliveriesRepository,
        @Inject(WORKER_RUNTIME) private readonly runtime: WorkerRuntime,
        private readonly runtimeCapabilities: AgentRuntimeCapabilitiesService,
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
        const state = this.drain.beginDrain();
        this.logger.log(`Agent scheduler ${state} (${this.drain.inFlight} job(s) in flight)`);
    }

    private get enabled(): boolean {
        return this.env.get('AGENT_ENABLED');
    }

    /** Canary lane configuration, or null when the operator has not enabled a rollout. */
    private canaryConfig() {
        return resolveCanaryConfig(
            {
                percent: process.env.AGENT_CANARY_PERCENT,
                canaryImage: process.env.AGENT_CANARY_IMAGE,
                stableImage: process.env.AGENT_WORKER_IMAGE,
                canaryAdapter: process.env.AGENT_CANARY_ADAPTER,
                stableAdapter: process.env.AGENT_STABLE_ADAPTER,
                salt: process.env.AGENT_CANARY_SALT,
            },
            this.runtime.name,
        );
    }

    /** What the runtime really reports. Null when the probe itself failed: scheduling continues, the gate is skipped. */
    private async capabilityStates(): Promise<Partial<Record<RuntimeCapability, CapabilityState>> | null> {
        try {
            const report = await this.runtimeCapabilities.get();
            return Object.fromEntries(
                (['git', 'shell', 'browser', 'mcp'] as const).map((feature) => [
                    feature,
                    { supported: report[feature], reason: report.unavailable?.[feature] },
                ]),
            ) as Partial<Record<RuntimeCapability, CapabilityState>>;
        } catch (error) {
            this.logger.warn(`Runtime capability probe failed; scheduling without the gate: ${sanitizeError(error)}`);
            return null;
        }
    }

    private warnMissingCapabilities(jobId: string, missing: { feature: string; reason: string }[]): void {
        const key = `${jobId}:${missing.map((entry) => entry.feature).join(',')}`;
        if (this.capabilityWarnings.has(key)) return;
        if (this.capabilityWarnings.size > 500) this.capabilityWarnings.clear();
        this.capabilityWarnings.add(key);
        this.logger.warn(
            `Job ${jobId} stays queued: ${this.runtime.name} lacks ${missing
                .map((entry) => `${entry.feature} (${entry.reason})`)
                .join('; ')}`,
        );
    }

    async tick(): Promise<void> {
        if (!this.enabled || this.ticking || this.drain.state !== 'accepting') return;
        this.ticking = true;
        try {
            const globalMax = this.env.get('AGENT_GLOBAL_MAX_CONCURRENT');
            const [counts, claimable] = await Promise.all([
                this.jobsRepository.schedulingCounts(),
                this.jobsRepository.listClaimable(20),
            ]);
            const canary = this.canaryConfig();
            const states = await this.capabilityStates();
            let active = counts.active;
            let budget = counts;

            await this.applyWarmPool();

            for (const job of orderClaimable(claimable)) {
                if (this.drain.state !== 'accepting' || active >= globalMax) break;
                // Defence in depth: the query already excludes them, but a paused job must never be claimed.
                if (job.paused) continue;

                const config = await this.configsRepository.findByScope(job.sourcePlugin, job.sourceScope ?? job.repositoryFullName);
                const request = quotaRequestFor(job, config?.agentModel);
                const decision = canAdmit(quotaLimitsFrom(process.env, config?.maxConcurrentJobs ?? 1), request, budget);
                if (!decision.admit) {
                    const retry = retryAt(decision, Date.now());
                    if (retry) {
                        // The queue is full: no later candidate fits either, so back this job off and end the tick.
                        await this.jobsRepository
                            .patch(job.id, { nextAttemptAt: retry })
                            .catch((error) => this.logger.warn(`Could not defer job ${job.id}: ${sanitizeError(error)}`));
                        break;
                    }
                    continue;
                }

                if (states) {
                    const gate = checkCapabilities(requiredCapabilitiesFor(job), states);
                    if (!gate.ok) {
                        this.warnMissingCapabilities(job.id, gate.missing);
                        continue;
                    }
                }

                const lane = chooseCanary(job.id, canary);
                const slot = this.drain.acquire(job.id);
                if (!slot.ok) break;

                // Compare-and-set claim: only one caller wins a QUEUED -> SCHEDULING race.
                const claimed = await this.jobsRepository.transition(
                    job.id,
                    ['QUEUED'],
                    'SCHEDULING',
                    lane ? { workerRuntime: lane.adapterId } : {},
                );
                if (!claimed) {
                    this.drain.release(job.id);
                    continue;
                }
                if (lane?.lane === 'canary') this.logger.log(`Job ${job.id} routed to canary runtime ${lane.adapterId}`);

                active += 1;
                budget = withClaim(budget, request);
                void this.worker
                    .run(claimed)
                    .catch((error) => {
                        this.logger.error(`Job ${claimed.id} pipeline crashed: ${sanitizeError(error)}`);
                        void this.worker.cleanup(claimed.id);
                    })
                    .finally(() => this.drain.release(job.id));
            }
        } catch (error) {
            this.logger.error(`Scheduler tick failed: ${sanitizeError(error)}`);
        } finally {
            this.ticking = false;
        }
        await this.pruneDeliveries();
    }

    /** Dashboard view: totals, queue, per-project concurrency, drain state and the canary share. */
    async capacitySnapshot(): Promise<CapacitySnapshot> {
        const counts = await this.jobsRepository.schedulingCounts();
        return buildCapacitySnapshot({
            counts,
            drainState: this.drain.state,
            globalMax: this.env.get('AGENT_GLOBAL_MAX_CONCURRENT'),
            canary: this.canaryConfig(),
            now: Date.now(),
        });
    }

    /** Only runs when the runtime exposes its own warm-pool hooks; never starts a container on its own. */
    private async applyWarmPool(): Promise<void> {
        try {
            const plan = await runWarmPoolPolicy(this.runtime, warmPoolPolicyFrom(process.env), Date.now());
            if (plan) this.logger.log(`Warm pool: ${plan.reason}`);
        } catch (error) {
            this.logger.warn(`Warm pool policy failed: ${sanitizeError(error)}`);
        }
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
