/**
 * Cost circuit breaker. A soft ceiling warns, a hard ceiling stops the run; the tighter of the job and project limits
 * wins. Pure: the caller supplies recorded spend and the two ceilings.
 */

export interface CostLimits {
    softUsd?: number | null;
    hardUsd?: number | null;
}

export interface ProjectCostLimits extends CostLimits {
    /** A project hard ceiling only stops when its budget action cancels running jobs. Defaults to true. */
    enforceHard?: boolean;
    /** Project month-to-date spend; the ceilings are compared with it. Defaults to the job spend (standalone use). */
    spentUsd?: number | null;
}

export type BreakerLevel = 'ok' | 'soft' | 'hard';
export type BreakerAction = 'continue' | 'warn' | 'stop';

export interface CostBreakerDecision {
    level: BreakerLevel;
    action: BreakerAction;
    spentUsd: number;
    /** Project month-to-date spend when the project limits carried it. */
    projectSpentUsd: number | null;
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

/** Job hard limits always stop; project hard limits stop only when the project's action cancels running jobs. */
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
    const projectSpent = ceiling(limits.project?.spentUsd, 'project spentUsd') ?? spentUsd;
    const enforceProjectHard = limits.project?.enforceHard !== false;

    const effectiveSoftUsd = tighter(jobSoft, projectSoft);
    const jobHardHit = jobHard !== null && spentUsd >= jobHard;
    const projectHardHit = enforceProjectHard && projectHard !== null && projectSpent >= projectHard;
    const hardUsd = tighter(jobHard, enforceProjectHard ? projectHard : null);
    const base = { spentUsd, projectSpentUsd: limits.project?.spentUsd === undefined || limits.project?.spentUsd === null ? null : projectSpent, effectiveSoftUsd, effectiveHardUsd: hardUsd };

    if (jobHardHit || projectHardHit) {
        const share = jobHardHit ? (jobHard && jobHard > 0 ? spentUsd / jobHard : null) : projectHard && projectHard > 0 ? projectSpent / projectHard : null;
        return {
            ...base,
            level: 'hard',
            action: 'stop',
            percent: share,
            remainingUsd: hardUsd === null ? null : Math.max(0, hardUsd - spentUsd),
            message: projectHardHit && !jobHardHit
                ? `The project's hard cost limit of ${money(projectHard!)} is reached (${money(projectSpent)} spent this month). The run stops.`
                : `The hard cost limit of ${money(hardUsd ?? spentUsd)} is reached (${money(spentUsd)} spent). The run stops.`,
        };
    }
    const jobSoftHit = jobSoft !== null && spentUsd >= jobSoft;
    const projectSoftHit = projectSoft !== null && projectSpent >= projectSoft;
    const softHit = jobSoftHit || projectSoftHit;
    return {
        ...base,
        level: softHit ? 'soft' : 'ok',
        action: softHit ? 'warn' : 'continue',
        percent: criticalPercent(spentUsd, jobSoft, jobHard, projectSpent, projectSoft, projectHard),
        remainingUsd: hardUsd === null ? null : Math.max(0, hardUsd - spentUsd),
        message: projectSoftHit && !jobSoftHit
            ? `The project's soft cost limit of ${money(projectSoft!)} is reached (${money(projectSpent)} spent this month); the run may continue.`
            : softHit
              ? `The soft cost limit of ${money(effectiveSoftUsd!)} is reached (${money(spentUsd)} spent); the run may continue.`
              : `Within the cost limits (${money(spentUsd)} spent).`,
    };
};

const criticalPercent = (jobSpent: number, jobSoft: number | null, jobHard: number | null, projectSpent: number, projectSoft: number | null, projectHard: number | null): number | null => {
    const shares: number[] = [];
    if (jobHard !== null && jobHard > 0) shares.push(jobSpent / jobHard);
    if (projectHard !== null && projectHard > 0) shares.push(projectSpent / projectHard);
    if (shares.length) return Math.max(...shares);
    if (jobSoft !== null && jobSoft > 0) shares.push(jobSpent / jobSoft);
    if (projectSoft !== null && projectSoft > 0) shares.push(projectSpent / projectSoft);
    return shares.length ? Math.max(...shares) : null;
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
