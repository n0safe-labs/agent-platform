/**
 * Cost circuit breaker. A soft ceiling warns, a hard ceiling stops the run; the tighter of the job and project limits
 * wins. Pure: the caller supplies recorded spend and the two ceilings.
 */

export interface CostLimits {
    softUsd?: number | null;
    hardUsd?: number | null;
}

export interface ProjectCostLimits extends CostLimits {
    /** A project hard ceiling only stops when its budget action is block. Defaults to true. */
    enforceHard?: boolean;
}

export type BreakerLevel = 'ok' | 'soft' | 'hard';
export type BreakerAction = 'continue' | 'warn' | 'stop';

export interface CostBreakerDecision {
    level: BreakerLevel;
    action: BreakerAction;
    spentUsd: number;
    effectiveSoftUsd: number | null;
    effectiveHardUsd: number | null;
    /** Share of the tightest ceiling; null when there is no ceiling. */
    percent: number | null;
    remainingUsd: number | null;
    message: string;
}

const money = (value: number): string => `$${value.toFixed(value < 0.01 ? 4 : 2)}`;

const ceiling = (value: number | null | undefined, label: string): number | null => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
    if (value < 0) throw new RangeError(`${label} must be non-negative`);
    return value;
};

const tighter = (...values: Array<number | null>): number | null => {
    const present = values.filter((value): value is number => value !== null);
    return present.length ? Math.min(...present) : null;
};

/** Job hard limits always stop; project hard limits stop only when the project's budget action blocks new work. */
export const evaluateCostBreaker = (
    spentUsd: number,
    limits: { job?: CostLimits | null; project?: ProjectCostLimits | null } = {},
): CostBreakerDecision => {
    if (typeof spentUsd !== 'number' || !Number.isFinite(spentUsd)) throw new TypeError('spentUsd must be a finite number');
    if (spentUsd < 0) throw new RangeError('spentUsd must be non-negative');
    const jobSoft = ceiling(limits.job?.softUsd, 'job softUsd');
    const jobHard = ceiling(limits.job?.hardUsd, 'job hardUsd');
    const projectSoft = ceiling(limits.project?.softUsd, 'project softUsd');
    const projectHard = ceiling(limits.project?.hardUsd, 'project hardUsd');
    const enforceProjectHard = limits.project?.enforceHard !== false;

    const effectiveSoftUsd = tighter(jobSoft, projectSoft);
    const jobHardHit = jobHard !== null && spentUsd >= jobHard;
    const projectHardHit = enforceProjectHard && projectHard !== null && spentUsd >= projectHard;
    const hardUsd = tighter(jobHard, enforceProjectHard ? projectHard : null);
    const base = { spentUsd, effectiveSoftUsd, effectiveHardUsd: hardUsd };

    if (jobHardHit || projectHardHit) {
        return {
            ...base,
            level: 'hard',
            action: 'stop',
            percent: hardUsd && hardUsd > 0 ? spentUsd / hardUsd : null,
            remainingUsd: hardUsd === null ? null : Math.max(0, hardUsd - spentUsd),
            message: `The hard cost limit of ${money(hardUsd ?? spentUsd)} is reached (${money(spentUsd)} spent). The run stops.`,
        };
    }
    const softHit = effectiveSoftUsd !== null && spentUsd >= effectiveSoftUsd;
    return {
        ...base,
        level: softHit ? 'soft' : 'ok',
        action: softHit ? 'warn' : 'continue',
        percent: criticalPercent(spentUsd, effectiveSoftUsd, hardUsd),
        remainingUsd: hardUsd === null ? null : Math.max(0, hardUsd - spentUsd),
        message: softHit
            ? `The soft cost limit of ${money(effectiveSoftUsd!)} is reached (${money(spentUsd)} spent); the run may continue.`
            : `Within the cost limits (${money(spentUsd)} spent).`,
    };
};

const criticalPercent = (spent: number, soft: number | null, hard: number | null): number | null => {
    if (hard !== null && hard > 0) return spent / hard;
    if (soft !== null && soft > 0) return spent / soft;
    return null;
};

/** Reads a `costLimit` JSON value from a job target or a request body; junk becomes "no limit" rather than a crash. */
export const parseCostLimits = (raw: unknown): CostLimits | null => {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const read = (key: string): number | null => {
        const item = value[key];
        const number = typeof item === 'string' && item.trim() ? Number(item) : item;
        return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? Math.round(number * 1_000_000) / 1_000_000 : null;
    };
    const softUsd = read('softUsd');
    const hardUsd = read('hardUsd');
    if (softUsd === null && hardUsd === null) return null;
    return { softUsd, hardUsd };
};

/** A hard ceiling below the soft one is a configuration mistake; swapping them keeps the breaker meaningful. */
export const normalizeCostLimits = (limits: CostLimits | null): CostLimits | null => {
    if (!limits) return null;
    const soft = ceiling(limits.softUsd, 'softUsd');
    const hard = ceiling(limits.hardUsd, 'hardUsd');
    if (soft !== null && hard !== null && hard < soft) return { softUsd: hard, hardUsd: soft };
    return { softUsd: soft, hardUsd: hard };
};
