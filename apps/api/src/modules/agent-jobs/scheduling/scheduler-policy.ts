/**
 * Pure scheduling policy used by AgentSchedulerService.
 *
 * Claim order: fair per project, but never across a priority boundary. Quotas: the runtime-adapters admission helper,
 * configured from the repository policy plus operator env vars. Capabilities and canary lanes are decided before a
 * claim. Nothing here touches the database, env service or a container.
 */

import { computeClaimOrder, type ProjectQueue } from '../orchestration/fair-scheduling';
import { decideAdmission, type AdmissionDecision, type QuotaLimits, type QuotaRequest, type QuotaUsage } from '../runtime-adapters/quotas';
import { routeRuntimeCanary, type RuntimeCanaryConfig, type RuntimeCanaryDecision } from '../runtime-adapters/canary';
import {
    WORKER_REQUIREMENTS,
    type CapabilityState,
    type RuntimeCapability,
    type WorkerRequirement,
} from '../runtime-adapters/runtime-adapter';
import { planWarmPool, type WarmPoolPlan, type WarmPoolPolicy, type WarmWorker } from '../runtime-adapters/warm-pool';
import type { DrainState } from '../runtime-adapters/draining';
import type { SchedulingCounts } from '../repositories/agent-jobs.repository';

// ---------------------------------------------------------------------------------------------------------------
// Fair claim order
// ---------------------------------------------------------------------------------------------------------------

export interface ClaimableJob {
    id: string;
    priority?: number;
    createdAt?: Date | number;
    sourcePlugin?: string | null;
    sourceScope?: string | null;
    repositoryFullName: string;
}

/** Stable identity of a project: the work scope on its platform, with the repository as the legacy fallback. */
export function projectKey(job: Pick<ClaimableJob, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): string {
    return `${job.sourcePlugin ?? 'github'}:${job.sourceScope ?? job.repositoryFullName}`;
}

const epoch = (value: Date | number | undefined): number => {
    if (value instanceof Date) return value.getTime();
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

/**
 * Fair order across projects without losing job priority: projects share turns inside one priority level (weighted
 * round-robin from `computeClaimOrder`), then the claims are stably sorted by job priority. A priority-10 job therefore
 * always precedes a priority-0 job, and equal jobs alternate between projects.
 */
export function orderClaimable<T extends ClaimableJob>(jobs: readonly T[]): T[] {
    if (!Array.isArray(jobs)) throw new TypeError('jobs must be an array');
    const byId = new Map(jobs.map((job) => [job.id, job]));
    if (byId.size !== jobs.length) throw new RangeError('job ids must be unique');

    const queues = new Map<string, { priority: number; jobs: { id: string; priority: number; createdAt: number }[] }>();
    for (const job of jobs) {
        const project = projectKey(job);
        const queue = queues.get(project) ?? { priority: 0, jobs: [] };
        queue.jobs.push({ id: job.id, priority: job.priority ?? 0, createdAt: epoch(job.createdAt) });
        queues.set(project, queue);
    }

    const claimable: ProjectQueue[] = [...queues.entries()].map(([project, queue]) => ({
        project,
        priority: queue.priority,
        jobs: queue.jobs,
    }));
    const claims = computeClaimOrder(claimable).sort((a, b) => b.jobPriority - a.jobPriority || a.order - b.order);
    return claims.map((claim) => byId.get(claim.jobId) as T);
}

// ---------------------------------------------------------------------------------------------------------------
// Quotas and backpressure
// ---------------------------------------------------------------------------------------------------------------

const UNLIMITED = Number.MAX_SAFE_INTEGER;
const DEFAULT_MAX_QUEUE = 500;
const DEFAULT_RETRY_AFTER_MS = 1_000;

export type QuotaEnvironment = Readonly<Record<string, string | undefined>>;

const nonNegative = (raw: string | undefined, fallback: number): number => {
    const value = Number.parseInt(raw ?? '', 10);
    return Number.isInteger(value) && value >= 0 ? value : fallback;
};

/** `0` means unlimited for the user/model/queue limits, matching "off by default". */
export function quotaLimitsFrom(environment: QuotaEnvironment, projectConcurrency: number): QuotaLimits {
    const project = Math.max(1, Math.trunc(projectConcurrency) || 1);
    return {
        projectConcurrency: project,
        userConcurrency: nonNegative(environment.AGENT_USER_MAX_CONCURRENT, 0) || UNLIMITED,
        modelConcurrency: nonNegative(environment.AGENT_MODEL_MAX_CONCURRENT, 0) || UNLIMITED,
        toolConcurrency: UNLIMITED,
        maxQueue: nonNegative(environment.AGENT_MAX_QUEUE, DEFAULT_MAX_QUEUE) || UNLIMITED,
        retryAfterMs: nonNegative(environment.AGENT_QUOTA_RETRY_AFTER_MS, DEFAULT_RETRY_AFTER_MS) || DEFAULT_RETRY_AFTER_MS,
    };
}

export interface QuotaJob {
    sourcePlugin?: string | null;
    sourceScope?: string | null;
    repositoryFullName: string;
    triggerActor?: string | null;
    agentModel?: string | null;
}

export function quotaRequestFor(job: QuotaJob, configuredModel?: string | null): QuotaRequest {
    return {
        project: projectKey(job),
        user: job.triggerActor?.trim() || 'anonymous',
        model: (job.agentModel ?? configuredModel)?.trim() || 'default',
        tool: 'runtime',
    };
}

export function quotaUsageFor(counts: SchedulingCounts, request: QuotaRequest): QuotaUsage {
    const project = counts.byProject.find((entry) => entry.project === request.project)?.active ?? 0;
    return {
        active: {
            project,
            user: counts.activeByUser[request.user] ?? 0,
            model: counts.activeByModel[request.model] ?? 0,
            tool: 0,
        },
        queued: counts.queued,
    };
}

export function canAdmit(
    limits: QuotaLimits,
    request: QuotaRequest,
    counts: SchedulingCounts,
): AdmissionDecision {
    return decideAdmission(limits, request, quotaUsageFor(counts, request));
}

/** Book a claim in the tick-local counts, so later candidates in the same tick see it. */
export function withClaim(counts: SchedulingCounts, request: QuotaRequest): SchedulingCounts {
    const byProject = counts.byProject.map((entry) =>
        entry.project === request.project
            ? { ...entry, active: entry.active + 1, queued: Math.max(0, entry.queued - 1) }
            : entry,
    );
    const bump = (values: Record<string, number>, key: string) =>
        key ? { ...values, [key]: (values[key] ?? 0) + 1 } : values;
    return {
        active: counts.active + 1,
        queued: Math.max(0, counts.queued - 1),
        byProject,
        activeByUser: bump(counts.activeByUser, request.user),
        activeByModel: bump(counts.activeByModel, request.model),
    };
}

/** A queue-full refusal moves the job's retry window; a concurrency refusal just waits for the next tick. */
export function retryAt(decision: AdmissionDecision, now: number): Date | null {
    return decision.admit || decision.reason !== 'queue-full' ? null : new Date(now + decision.retryAfterMs);
}

// ---------------------------------------------------------------------------------------------------------------
// Runtime capabilities
// ---------------------------------------------------------------------------------------------------------------

const READ_ONLY_ROLES = new Set(['code_reviewer', 'issue_triage']);

/**
 * What the worker really needs. A job may state it explicitly; otherwise solving needs git + shell and a read-only
 * review only needs git. An unknown capability name is ignored rather than invented as supported.
 */
export function requiredCapabilitiesFor(job: {
    role?: string | null;
    policySnapshot?: Record<string, unknown> | null;
}): WorkerRequirement[] {
    const declared = job.policySnapshot?.requiredCapabilities;
    if (Array.isArray(declared)) {
        const selected = WORKER_REQUIREMENTS.filter((feature) => declared.includes(feature));
        if (selected.length) return [...selected];
    }
    const readOnly = READ_ONLY_ROLES.has(job.role ?? '') || job.policySnapshot?.toolPreset === 'read-only';
    return readOnly ? ['git'] : ['git', 'shell'];
}

export interface CapabilityGate {
    ok: boolean;
    missing: { feature: WorkerRequirement; reason: string }[];
}

export function checkCapabilities(
    requirements: readonly WorkerRequirement[],
    states: Partial<Record<RuntimeCapability, CapabilityState>>,
): CapabilityGate {
    const missing = requirements
        .filter((feature) => !states[feature]?.supported)
        .map((feature) => ({ feature, reason: states[feature]?.reason ?? 'not reported by the runtime' }));
    return { ok: missing.length === 0, missing };
}

// ---------------------------------------------------------------------------------------------------------------
// Canary lane
// ---------------------------------------------------------------------------------------------------------------

export interface CanarySettings {
    percent?: string;
    canaryImage?: string;
    stableImage?: string;
    canaryAdapter?: string;
    stableAdapter?: string;
    salt?: string;
}

/** A lane is configured only when both images and a 1..100 percentage exist; otherwise scheduling stays stable. */
export function resolveCanaryConfig(settings: CanarySettings, runtimeName: string): RuntimeCanaryConfig | null {
    const percent = Number.parseInt(settings.percent ?? '', 10);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) return null;
    const canaryImage = settings.canaryImage?.trim();
    const stableImage = settings.stableImage?.trim();
    if (!canaryImage || !stableImage) return null;
    return {
        percent,
        stable: { adapterId: settings.stableAdapter?.trim() || runtimeName, image: stableImage },
        canary: { adapterId: settings.canaryAdapter?.trim() || runtimeName, image: canaryImage },
        salt: settings.salt?.trim() || undefined,
    };
}

/** Deterministic per job id, so a retry never moves between lanes. */
export function chooseCanary(jobId: string, config: RuntimeCanaryConfig | null): RuntimeCanaryDecision | null {
    return config ? routeRuntimeCanary(jobId, config) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Warm pool (only when the runtime really exposes the hooks)
// ---------------------------------------------------------------------------------------------------------------

export interface WarmPoolRuntimeHooks {
    listWarmWorkers?: () => Promise<WarmWorker[]>;
    applyWarmPoolPlan?: (plan: WarmPoolPlan) => Promise<void>;
}

export function supportsWarmPool(runtime: unknown): runtime is Required<WarmPoolRuntimeHooks> {
    const hooks = runtime as WarmPoolRuntimeHooks | null;
    return typeof hooks?.listWarmWorkers === 'function' && typeof hooks.applyWarmPoolPlan === 'function';
}

export function warmPoolPolicyFrom(environment: QuotaEnvironment): WarmPoolPolicy | null {
    const desired = nonNegative(environment.AGENT_WARM_POOL_DESIRED, 0);
    if (desired === 0) return null;
    const min = nonNegative(environment.AGENT_WARM_POOL_MIN, 0);
    const max = nonNegative(environment.AGENT_WARM_POOL_MAX, desired);
    return {
        desired,
        min: Math.min(min, max),
        max: Math.max(min, max),
        idleTtlMs: nonNegative(environment.AGENT_WARM_POOL_IDLE_TTL_MS, 300_000),
    };
}

/**
 * Plans and applies the warm pool through the runtime's own hooks. Returns null (and does nothing) when the runtime
 * has no warm-pool support: no container is ever started on the scheduler's initiative.
 */
export async function applyWarmPool(
    runtime: unknown,
    policy: WarmPoolPolicy | null,
    now: number,
): Promise<WarmPoolPlan | null> {
    if (!policy || !supportsWarmPool(runtime)) return null;
    const workers = await runtime.listWarmWorkers();
    const plan = planWarmPool(workers, policy, now);
    await runtime.applyWarmPoolPlan(plan);
    return plan;
}

// ---------------------------------------------------------------------------------------------------------------
// Capacity snapshot
// ---------------------------------------------------------------------------------------------------------------

export interface CapacitySnapshot {
    at: number;
    drainState: DrainState;
    globalMax: number;
    canaryPercent: number | null;
    counts: SchedulingCounts;
}

export function buildCapacitySnapshot(input: {
    counts: SchedulingCounts;
    drainState: DrainState;
    globalMax: number;
    canary: RuntimeCanaryConfig | null;
    now: number;
}): CapacitySnapshot {
    return {
        at: input.now,
        drainState: input.drainState,
        globalMax: input.globalMax,
        canaryPercent: input.canary?.percent ?? null,
        counts: input.counts,
    };
}
