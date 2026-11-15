/**
 * Deterministic canary routing by job id.
 *
 * The same job always lands in the same lane, so retries and restarts do not flip runtimes. The bucket comes from FNV-1a over
 * the salted id, which is stable across processes and platforms. 0% and 100% are explicit so they never depend on the hash.
 */

export interface CanaryTarget {
    runtime: string;
    image: string;
}

export interface CanaryConfig {
    /** Percentage of jobs routed to the canary lane, 0..100. */
    percent: number;
    canary: CanaryTarget;
    stable: CanaryTarget;
    /** Changes the bucket without changing the percentage. */
    salt?: string;
}

export interface CanaryDecision {
    lane: 'canary' | 'stable';
    bucket: number;
    percent: number;
    runtime: string;
    image: string;
    reason: string;
}

const DEFAULT_SALT = 'agent-canary';
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const hash32 = (value: string): number => {
    let hash = FNV_OFFSET;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, FNV_PRIME);
    }
    return hash >>> 0;
};

const assertJobId = (jobId: string): void => {
    if (typeof jobId !== 'string' || jobId.trim() === '') throw new TypeError('job id must be a non-empty string');
};

const assertTarget = (target: CanaryTarget, label: string): CanaryTarget => {
    if (
        typeof target !== 'object' ||
        target === null ||
        typeof target.runtime !== 'string' ||
        target.runtime.trim() === '' ||
        typeof target.image !== 'string' ||
        target.image.trim() === ''
    ) {
        throw new TypeError(`${label} lane needs a non-empty runtime and image`);
    }
    return { runtime: target.runtime, image: target.image };
};

/** Stable bucket in 0..99. Jobs with the same id and salt always get the same bucket. */
export function canaryBucket(jobId: string, salt = DEFAULT_SALT): number {
    assertJobId(jobId);
    if (typeof salt !== 'string') throw new TypeError('canary salt must be a string');
    return hash32(`${salt}\u0000${jobId}`) % 100;
}

export function routeCanary(jobId: string, config: CanaryConfig): CanaryDecision {
    assertJobId(jobId);
    if (typeof config !== 'object' || config === null) throw new TypeError('canary config must be an object');
    const percent = config.percent;
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
        throw new RangeError('canary percent must be between 0 and 100');
    }
    if (config.salt !== undefined && typeof config.salt !== 'string') throw new TypeError('canary salt must be a string');

    const canary = assertTarget(config.canary, 'canary');
    const stable = assertTarget(config.stable, 'stable');
    const bucket = canaryBucket(jobId, config.salt ?? DEFAULT_SALT);

    const choose = (lane: 'canary' | 'stable', reason: string): CanaryDecision => {
        const target = lane === 'canary' ? canary : stable;
        return { lane, bucket, percent, runtime: target.runtime, image: target.image, reason };
    };

    if (percent === 0) return choose('stable', 'stable lane: canary disabled (0%)');
    if (percent === 100) return choose('canary', 'canary lane: canary enabled (100%)');
    const lane = bucket < percent ? 'canary' : 'stable';
    return choose(lane, `${lane} lane: bucket ${bucket} ${lane === 'canary' ? '<' : '>='} ${percent}%`);
}
