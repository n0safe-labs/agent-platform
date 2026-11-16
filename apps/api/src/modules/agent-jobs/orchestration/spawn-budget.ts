/**
 * Sub-agent budget contract: a spawn carries the most steps, minutes and cost it may consume, and a parent may only
 * reserve spawning when its remaining pool still covers the child. Pure arithmetic, so the rule is testable without a DB.
 */

export interface SpawnBudget {
    /** Model calls the child may make. */
    maxSteps: number;
    /** Wall-clock minutes the child may run. */
    maxMinutes: number;
    /** Money the child may spend; null means unpriced/unbounded. */
    maxCostUsd: number | null;
}

export interface SpawnBudgetConfig {
    maxSteps?: number | null;
    jobTimeoutSeconds?: number | null;
}

const positiveInt = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 1 ? value : null;

const positiveNumber = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 1 ? value : null;

const nonNegativeNumber = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

const snapshotOf = (value: Record<string, unknown> | null | undefined): Record<string, unknown> =>
    typeof value === 'object' && value !== null ? value : {};

/** Parse a persisted budget; anything malformed is no budget at all (never a half-enforced one). */
export function normalizeSpawnBudget(value: unknown): SpawnBudget | null {
    if (typeof value !== 'object' || value === null) return null;
    const raw = value as Record<string, unknown>;
    const maxSteps = positiveInt(raw.maxSteps);
    const maxMinutes = positiveNumber(raw.maxMinutes);
    if (maxSteps === null || maxMinutes === null) return null;
    if (raw.maxCostUsd === null || raw.maxCostUsd === undefined) return { maxSteps, maxMinutes, maxCostUsd: null };
    const maxCostUsd = nonNegativeNumber(raw.maxCostUsd);
    return maxCostUsd === null ? null : { maxSteps, maxMinutes, maxCostUsd };
}

/** The pool a parent splits between its children. An explicit snapshot wins; otherwise the project's run limits do. */
export function budgetPool(parentSnapshot: Record<string, unknown> | null | undefined, config: SpawnBudgetConfig | null | undefined): SpawnBudget {
    const snapshot = snapshotOf(parentSnapshot);
    const explicit = normalizeSpawnBudget(snapshot.spawnBudgetPool) ?? normalizeSpawnBudget(snapshot.spawnBudget);
    if (explicit) return explicit;

    const maxSteps = positiveInt(config?.maxSteps) ?? 200;
    const minutes = Math.max(1, Math.ceil((positiveInt(config?.jobTimeoutSeconds) ?? 900) / 60));
    return { maxSteps, maxMinutes: minutes, maxCostUsd: null };
}

/** Split a pool across the children it may hold. Every child gets at least one step/minute. */
export function perChildBudget(pool: SpawnBudget, slots: number): SpawnBudget {
    const width = Math.max(1, Math.floor(slots));
    return {
        maxSteps: Math.max(1, Math.floor(pool.maxSteps / width)),
        maxMinutes: Math.max(1, Math.floor(pool.maxMinutes / width)),
        maxCostUsd: pool.maxCostUsd === null ? null : Math.round((pool.maxCostUsd / width) * 1_000_000) / 1_000_000,
    };
}

/** The budget a child was given, from the policy snapshot written when it was spawned. */
export function childBudgetOf(job: { policySnapshot?: Record<string, unknown> | null } | null | undefined): SpawnBudget | null {
    if (!job) return null;
    return normalizeSpawnBudget(snapshotOf(job.policySnapshot).spawnBudget);
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** What is left of the pool after reserving every budget already handed to a child. */
export function remainingBudget(pool: SpawnBudget, reserved: ReadonlyArray<SpawnBudget | null>): SpawnBudget {
    const budgets = reserved.filter((budget): budget is SpawnBudget => budget !== null);
    const costs = budgets.flatMap((budget) => (budget.maxCostUsd === null ? [] : [budget.maxCostUsd]));
    return {
        maxSteps: Math.max(0, pool.maxSteps - sum(budgets.map((budget) => budget.maxSteps))),
        maxMinutes: Math.max(0, pool.maxMinutes - sum(budgets.map((budget) => budget.maxMinutes))),
        maxCostUsd: pool.maxCostUsd === null ? null : Math.max(0, pool.maxCostUsd - sum(costs)),
    };
}

/** Why a child cannot be spawned, or null when the remaining pool covers it. */
export function budgetShortfall(remaining: SpawnBudget, requested: SpawnBudget): string | null {
    const short: string[] = [];
    if (requested.maxSteps > remaining.maxSteps) short.push(`${requested.maxSteps} steps > ${remaining.maxSteps} left`);
    if (requested.maxMinutes > remaining.maxMinutes) short.push(`${requested.maxMinutes} min > ${remaining.maxMinutes} left`);
    if (requested.maxCostUsd !== null && remaining.maxCostUsd !== null && requested.maxCostUsd > remaining.maxCostUsd + 1e-9) {
        short.push(`$${requested.maxCostUsd} > $${remaining.maxCostUsd} left`);
    }
    return short.length ? short.join(', ') : null;
}

/** Reserve one child's budget from what is left. */
export function reserveBudget(remaining: SpawnBudget, requested: SpawnBudget): SpawnBudget {
    return {
        maxSteps: Math.max(0, remaining.maxSteps - requested.maxSteps),
        maxMinutes: Math.max(0, remaining.maxMinutes - requested.maxMinutes),
        maxCostUsd: remaining.maxCostUsd === null ? null : Math.max(0, remaining.maxCostUsd - (requested.maxCostUsd ?? 0)),
    };
}

/** States in which a child can still consume (or hold) its budget. */
export const ORPHAN_STATES = ['QUEUED', 'SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING'] as const;

export interface OrphanCandidateJob {
    id: string;
    state: string;
    parentJobId?: string | null;
    startedAt?: Date | null;
    createdAt?: Date | null;
    policySnapshot?: Record<string, unknown> | null;
}

export interface OrphanFinding {
    reason: string;
    elapsedMinutes: number;
    budget: SpawnBudget;
}

/** A child stuck in a live state after the minutes its own budget allowed. */
export function orphanFinding(job: OrphanCandidateJob, now: Date): OrphanFinding | null {
    if (!job.parentJobId || !(ORPHAN_STATES as readonly string[]).includes(job.state)) return null;
    const budget = childBudgetOf(job);
    if (!budget) return null;
    const since = job.startedAt ?? job.createdAt;
    if (!since) return null;
    const elapsedMinutes = (now.getTime() - since.getTime()) / 60_000;
    if (!Number.isFinite(elapsedMinutes) || elapsedMinutes <= budget.maxMinutes) return null;
    return {
        reason: `${job.state.toLowerCase()} for ${elapsedMinutes.toFixed(1)} min, over its ${budget.maxMinutes} min budget`,
        elapsedMinutes,
        budget,
    };
}
