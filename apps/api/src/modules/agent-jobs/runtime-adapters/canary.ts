/**
 * Canary routing for runtime adapters.
 *
 * Reuses the deterministic orchestration router: a job id always maps to the same bucket, so retries and controller
 * restarts do not move a job between the stable and canary image.
 */

import { canaryBucket, routeCanary } from '../orchestration/canary-router';

export { canaryBucket };

export interface RuntimeCanaryTarget {
    adapterId: string;
    image: string;
}

export interface RuntimeCanaryConfig {
    /** Percentage of jobs routed to canary, 0..100. */
    percent: number;
    stable: RuntimeCanaryTarget;
    canary: RuntimeCanaryTarget;
    salt?: string;
}

export interface RuntimeCanaryDecision {
    lane: 'stable' | 'canary';
    bucket: number;
    adapterId: string;
    image: string;
    reason: string;
}

export function routeRuntimeCanary(jobId: string, config: RuntimeCanaryConfig): RuntimeCanaryDecision {
    const decision = routeCanary(jobId, {
        percent: config.percent,
        salt: config.salt,
        stable: { runtime: config.stable.adapterId, image: config.stable.image },
        canary: { runtime: config.canary.adapterId, image: config.canary.image },
    });
    return {
        lane: decision.lane,
        bucket: decision.bucket,
        adapterId: decision.runtime,
        image: decision.image,
        reason: decision.reason,
    };
}
