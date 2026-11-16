import type { HarnessSpec } from './spec';

export type HarnessAbVariant = 'a' | 'b';

export interface HarnessAbAssignment {
    jobId: string;
    percentage: number;
    bucket: number;
    variant: HarnessAbVariant;
}

/**
 * FNV-1a over the job id, folded into 0..99. The same job id always lands in the same bucket,
 * so a retried job does not switch variants.
 */
export function harnessAbBucket(jobId: string): number {
    let hash = 2166136261;
    for (let index = 0; index < jobId.length; index += 1) {
        hash ^= jobId.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) % 100;
}

/** Percentage is the share routed to variant `b`; 0 always returns `a`, 100 always `b`. */
export function routeHarnessAb(jobId: string, percentage: number): HarnessAbVariant {
    const bucket = harnessAbBucket(jobId);
    const share = Number.isFinite(percentage) ? Math.min(100, Math.max(0, percentage)) : 0;
    return bucket < share ? 'b' : 'a';
}

export function assignHarnessAb(jobId: string, percentage: number): HarnessAbAssignment {
    const share = Number.isFinite(percentage) ? Math.min(100, Math.max(0, percentage)) : 0;
    return { jobId, percentage: share, bucket: harnessAbBucket(jobId), variant: routeHarnessAb(jobId, share) };
}

/** Route a subject to a variant of a harness. `metadata.abPercentage` is the share sent to `b`; 50 when unset. */
export function routeHarness(spec: HarnessSpec, subject: string): HarnessAbVariant {
    const raw = spec.metadata.abPercentage;
    const percentage = typeof raw === 'number' && Number.isFinite(raw) ? raw : 50;
    return routeHarnessAb(subject, percentage);
}

export type HarnessCanaryLane = 'control' | 'canary';

export interface HarnessCanaryAssignment {
    jobId: string;
    percentage: number;
    bucket: number;
    lane: HarnessCanaryLane;
}

/** Deterministic canary lane: the same job id always lands in the same lane, retries included. */
export function assignHarnessCanary(jobId: string, percentage: number): HarnessCanaryAssignment {
    const share = Number.isFinite(percentage) ? Math.min(100, Math.max(0, percentage)) : 0;
    const bucket = harnessAbBucket(jobId);
    return { jobId, percentage: share, bucket, lane: bucket < share ? 'canary' : 'control' };
}

